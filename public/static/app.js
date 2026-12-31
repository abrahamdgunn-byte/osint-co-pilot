const state = {
  ledger: [],
};

async function api(path, options) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.detail;
    const message = typeof detail === "string"
      ? detail
      : detail?.problems?.join(" ") || detail?.message || "Request failed";
    throw new Error(message);
  }
  return data;
}

function showScreen(name) {
  document.querySelectorAll(".screen").forEach((screen) => screen.classList.add("hidden"));
  document.getElementById(`screen-${name}`).classList.remove("hidden");
  document.querySelectorAll(".tabs button").forEach((button) => {
    button.classList.toggle("active", button.dataset.screen === name);
  });
  if (name === "review") loadReview();
  if (name === "graph") loadGraph();
  if (name === "ach") loadAch();
  if (name === "report") loadReportForm();
}

async function refreshStatus() {
  const status = await api("/api/status");
  const sample = status.sample_data ? "Sample source data." : "Live source data.";
  const sources = status.source || "Sources";
  document.getElementById("status").textContent =
    `${sample} ${sources}. Ledger entries: ${status.chain.entries}. Chain ${status.chain.ok ? "verified" : "broken"}.`;
}

document.querySelectorAll(".tabs button").forEach((button) => {
  button.addEventListener("click", () => showScreen(button.dataset.screen));
});

document.getElementById("search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = document.getElementById("query").value;
  const resultBox = document.getElementById("search-result");
  try {
    const result = await api("/api/search", { method: "POST", body: JSON.stringify({ query }) });
    resultBox.className = "note ok";
    resultBox.textContent =
      `${result.hits.length} hits. Proposed ${result.proposed_entities} entities, ` +
      `${result.proposed_relationships} relationships, ${result.merge_proposals} merge proposals.` +
      (result.sample_data ? " Results are sample data." : "");
    const hits = document.getElementById("hits");
    hits.innerHTML = result.hits.map((hit) => `
      <li>
        <strong>${escapeHtml(hit.title || hit.company_name || "")}</strong>
        <div>${escapeHtml(hit.company_number || "")} · ${escapeHtml(hit.company_status || "")}</div>
        <div>${escapeHtml(hit.address_snippet || "")}</div>
      </li>
    `).join("") || "<li>No Companies House hits for that seed.</li>";
    await refreshStatus();
  } catch (error) {
    resultBox.className = "note error";
    resultBox.textContent = error.message;
  }
});

async function loadReview() {
  const queue = await api("/api/review");
  const root = document.getElementById("review");
  const blocks = [];

  queue.entities.forEach((item) => {
    blocks.push(queueItem(
      `Entity · ${item.display_name}`,
      `${item.entity_type} · ${item.entity_key} · evidence ${item.evidence_entry_ids.join(", ")}`,
      "entity_assertion",
      item.assertion_id,
    ));
  });
  queue.relationships.forEach((item) => {
    blocks.push(queueItem(
      `Relationship · ${item.relationship_type}`,
      `${item.subject_entity_key} → ${item.object_entity_key} · evidence ${item.evidence_entry_ids.join(", ")}`,
      "relationship_assertion",
      item.assertion_id,
    ));
  });
  queue.merges.forEach((item) => {
    const payload = item.payload || {};
    blocks.push(queueItem(
      "Merge proposal",
      `${payload.left_entity_key} and ${payload.right_entity_key}. ${payload.reason || ""}`,
      "merge",
      item.id,
    ));
  });

  root.innerHTML = blocks.join("") || "<p class='note'>The review queue is empty.</p>";
  root.querySelectorAll("[data-decide]").forEach((button) => {
    button.addEventListener("click", async () => {
      const article = button.closest(".queue-item");
      const kind = article.dataset.kind;
      if (kind === "merge") {
        await decideMerge(Number(article.dataset.id))(button.dataset.decide);
      } else {
        await decideAssertion(kind, article.dataset.id)(button.dataset.decide);
      }
    });
  });
}

function queueItem(title, detail, kind, id) {
  return `
    <article class="queue-item" data-kind="${escapeHtml(kind)}" data-id="${escapeHtml(id)}">
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(detail)}</p>
      <div class="actions">
        <button data-decide="accept" type="button">Accept</button>
        <button data-decide="reject" type="button">Reject</button>
        <button data-decide="defer" type="button">Defer</button>
      </div>
    </article>
  `;
}

function decideAssertion(kind, assertionId) {
  return async (decision) => {
    await api(`/api/review/assertions/${kind}/${assertionId}`, {
      method: "POST",
      body: JSON.stringify({ decision, rationale: `Analyst chose ${decision}.` }),
    });
    await loadReview();
    await refreshStatus();
  };
}

function decideMerge(proposalId) {
  return async (decision) => {
    await api(`/api/review/merges/${proposalId}`, {
      method: "POST",
      body: JSON.stringify({ decision, rationale: `Analyst chose ${decision}.` }),
    });
    await loadReview();
    await refreshStatus();
  };
}

async function loadGraph() {
  const [graph, timeline] = await Promise.all([api("/api/graph"), api("/api/timeline")]);
  drawGraph(graph);
  const list = document.getElementById("timeline");
  list.innerHTML = timeline.map((item) => `
    <li class="evidence-item">
      <strong>ledger:${item.id}</strong> · ${escapeHtml(item.source_id)}
      <div>${escapeHtml(item.excerpt || "")}</div>
      <div class="note">${escapeHtml(item.source_url || "")}</div>
      <div class="note">hash ${escapeHtml(item.entry_hash)}</div>
    </li>
  `).join("") || "<li class='note'>No evidence yet.</li>";
}

function drawGraph(graph) {
  const svg = document.getElementById("graph");
  const nodes = graph.nodes;
  if (!nodes.length) {
    svg.innerHTML = "<text x='24' y='40'>Accept assertions in the review queue to populate the graph.</text>";
    return;
  }
  const companies = nodes.filter((node) => node.entity_type === "company");
  const people = nodes.filter((node) => node.entity_type !== "company");
  const positions = {};
  const place = (group, x) => {
    group.forEach((node, index) => {
      const span = Math.max(group.length - 1, 1);
      positions[node.entity_key] = {
        x,
        y: 56 + (index * 250) / span,
      };
    });
  };
  place(companies, 90);
  place(people, 270);
  const edges = graph.edges.map((edge) => {
    const a = positions[edge.source];
    const b = positions[edge.target];
    if (!a || !b) return "";
    return `<line class="edge" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"></line>`;
  }).join("");
  const circles = nodes.map((node) => {
    const p = positions[node.entity_key];
    return `
      <g class="node ${node.entity_type}" data-key="${escapeHtml(node.entity_key)}" transform="translate(${p.x} ${p.y})">
        <circle r="18"></circle>
        ${labelMarkup(node.display_name)}
      </g>
    `;
  }).join("");
  svg.innerHTML = edges + circles;
  svg.querySelectorAll(".node").forEach((node) => {
    node.addEventListener("click", () => showEvidence(node.dataset.key));
  });
}

async function showEvidence(entityKey) {
  const panel = document.getElementById("evidence-panel");
  try {
    const data = await api(`/api/entities/${encodeURIComponent(entityKey)}`);
    panel.innerHTML = `
      <h3>${escapeHtml(data.display_name)}</h3>
      <p class="note">${escapeHtml(data.entity_key)}</p>
      ${data.evidence.map((item) => `
        <article class="evidence-item">
          <strong>ledger:${item.id}</strong>
          <div>${escapeHtml(item.excerpt || "")}</div>
          <div class="note">${escapeHtml(item.source_url || "")}</div>
          <div class="note">retrieved ${escapeHtml(item.retrieved_at || item.recorded_at || "")}</div>
          <div class="note">sha256 ${escapeHtml(item.payload_sha256)}</div>
        </article>
      `).join("")}
    `;
  } catch (error) {
    panel.innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
  }
}

async function loadAch() {
  const matrix = await api("/api/ach");
  const root = document.getElementById("ach");
  if (!matrix.evidence.length) {
    root.innerHTML = "<p class='note'>Search and collect evidence before scoring the matrix.</p>";
    return;
  }
  const header = matrix.hypotheses.map((hypothesis) => `<th>${escapeHtml(hypothesis)}</th>`).join("");
  const rows = matrix.evidence.map((item) => {
    const cells = matrix.hypotheses.map((hypothesis) => {
      const cell = matrix.cells.find((entry) =>
        entry.evidence_entry_id === item.id && entry.hypothesis === hypothesis
      );
      const score = cell?.score || "unscored";
      return `
        <td>
          <select data-evidence="${item.id}" data-hypothesis="${escapeHtml(hypothesis)}">
            ${["unscored", "consistent", "inconsistent", "neutral"].map((option) =>
              `<option value="${option}" ${option === score ? "selected" : ""}>${option}</option>`
            ).join("")}
          </select>
        </td>
      `;
    }).join("");
    return `<tr><th>ledger:${item.id}<div class="note">${escapeHtml(item.excerpt || "")}</div></th>${cells}</tr>`;
  }).join("");
  root.innerHTML = `<table><thead><tr><th>Evidence</th>${header}</tr></thead><tbody>${rows}</tbody></table>`;
  root.querySelectorAll("select").forEach((select) => {
    select.addEventListener("change", async () => {
      if (select.value === "unscored") return;
      await api("/api/ach", {
        method: "POST",
        body: JSON.stringify({
          evidence_entry_id: Number(select.dataset.evidence),
          hypothesis: select.dataset.hypothesis,
          score: select.value,
        }),
      });
      await refreshStatus();
    });
  });
}

function claimRow(text = "", citation = "") {
  const wrap = document.createElement("div");
  wrap.className = "claim";
  wrap.innerHTML = `
    <label>Claim <input class="claim-text" value="${escapeHtml(text)}"></label>
    <label>Ledger citation ids <input class="claim-cites" value="${escapeHtml(citation)}" placeholder="1, 2"></label>
    <button class="remove-claim" type="button">Remove claim</button>
  `;
  wrap.querySelector(".remove-claim").addEventListener("click", () => wrap.remove());
  return wrap;
}

async function loadReportForm() {
  state.ledger = await api("/api/ledger");
  const root = document.getElementById("claims");
  if (!root.childElementCount) {
    root.appendChild(claimRow(
      "NORTHWIND ANALYTICS LTD is recorded as an active company.",
      state.ledger.find((entry) => entry.entry_type === "evidence")?.id || "",
    ));
    root.appendChild(claimRow("This claim has no citation yet.", ""));
  }
}

document.getElementById("add-claim").addEventListener("click", () => {
  document.getElementById("claims").appendChild(claimRow());
});

document.getElementById("make-report").addEventListener("click", async () => {
  const output = document.getElementById("report-output");
  const claims = [...document.querySelectorAll(".claim")].map((row) => ({
    text: row.querySelector(".claim-text").value,
    citation_ids: row.querySelector(".claim-cites").value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => Number(part)),
  }));
  try {
    const result = await api("/api/report", {
      method: "POST",
      body: JSON.stringify({
        title: document.getElementById("report-title").value,
        claims,
      }),
    });
    output.className = "report";
    output.textContent = result.markdown;
  } catch (error) {
    output.className = "report error";
    output.textContent = error.message;
  }
});

function labelMarkup(value) {
  const words = String(value).split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > 16 && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 3).map((line, index) =>
    `<text text-anchor="middle" y="${32 + index * 12}">${escapeHtml(line)}</text>`
  ).join("");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

refreshStatus().catch((error) => {
  document.getElementById("status").textContent = error.message;
});
