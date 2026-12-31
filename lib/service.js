import { randomUUID } from "node:crypto";
import * as ledger from "./ledger.js";
import { companiesHouse, listConnectors, openSanctions } from "./connectors.js";
import { namesLookSimilar, personKey } from "./entityResolution.js";
import { ReportError, generateReport } from "./report.js";

const ACTOR_SYSTEM = "system";
const ACTOR_ANALYST = "analyst";

export class ServiceError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function asNumber(value) {
  return typeof value === "bigint" ? Number(value) : Number(value);
}

function jsonable(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) out[key] = value.toISOString();
    else if (typeof value === "bigint") out[key] = Number(value);
    else if (Array.isArray(value)) out[key] = value.map((item) => (typeof item === "bigint" ? Number(item) : item));
    else out[key] = value;
  }
  if (out.id != null) out.id = asNumber(out.id);
  if (out.ledger_entry_id != null) out.ledger_entry_id = asNumber(out.ledger_entry_id);
  if (Array.isArray(out.evidence_entry_ids)) {
    out.evidence_entry_ids = out.evidence_entry_ids.map(asNumber);
  }
  return out;
}

function excerpt(record) {
  const body = record?.body ?? record;
  if (body && typeof body === "object") {
    if (body.company_name) {
      return `${body.company_name} (${body.company_number}), status ${body.company_status}`;
    }
    if (Array.isArray(body.items)) {
      const titles = body.items.slice(0, 4).map((item) => item?.title || item?.name || item?.company_number);
      return titles.filter(Boolean).join("; ") || `${record?.source_id || "source"} list response`;
    }
    if (body.responses && typeof body.responses === "object") {
      const matches = openSanctions.flattenMatches({ body });
      if (!matches.length) return "OpenSanctions: no match candidates";
      return matches
        .slice(0, 4)
        .map((item) => `${item.result.caption || item.result.id} (score ${item.result.score ?? "n/a"})`)
        .join("; ");
    }
  }
  return `${record?.source_id || "source"} record`;
}

async function existingEntityKeys(query) {
  const rows = await query(
    "select distinct entity_key from entity_assertion_status where review_status <> 'reject'",
  );
  return new Set(rows.map((row) => row.entity_key));
}

async function existingRelationship(query, subject, relType, obj) {
  const rows = await query(
    `select 1 from relationship_assertion_status
     where subject_entity_key = $1 and relationship_type = $2
       and object_entity_key = $3 and review_status <> 'reject'
     limit 1`,
    [subject, relType, obj],
  );
  return rows.length > 0;
}

async function mergeAlreadyRecorded(query, left, right) {
  const [a, b] = [left, right].sort();
  const proposals = await query(
    `select 1 from ledger_entries
     where entry_type = 'merge_proposal'
       and payload->>'left_entity_key' = $1
       and payload->>'right_entity_key' = $2
     limit 1`,
    [a, b],
  );
  if (proposals.length) return true;
  const decisions = await query(
    `select 1 from merge_decisions
     where (left_entity_key = $1 and right_entity_key = $2)
        or (left_entity_key = $2 and right_entity_key = $1)
     limit 1`,
    [a, b],
  );
  return decisions.length > 0;
}

async function writeEvidence(query, record) {
  return ledger.appendEntry(query, {
    entryType: "evidence",
    sourceId: record.source_id,
    sourceUrl: record.source_url,
    retrievedAt: record.retrieved_at,
    actor: ACTOR_SYSTEM,
    payload: {
      kind: record.kind,
      sample: record.sample,
      body: record.body,
      excerpt: excerpt(record),
      license: record.license ?? null,
      attribution: record.attribution ?? null,
    },
  });
}

async function assertEntity(query, entity) {
  const keys = await existingEntityKeys(query);
  if (keys.has(entity.entityKey)) return null;
  const assertionId = randomUUID();
  const sourceId = entity.sourceId || companiesHouse.SOURCE_ID;
  const entry = await ledger.appendEntry(query, {
    entryType: "entity_assertion",
    sourceId,
    actor: ACTOR_SYSTEM,
    payload: {
      assertion_id: assertionId,
      entity_key: entity.entityKey,
      entity_type: entity.entityType,
      display_name: entity.displayName,
      identifiers: entity.identifiers,
      attributes: entity.attributes,
      evidence_entry_ids: entity.evidenceIds,
    },
  });
  const rows = await query(
    `insert into entity_assertions (
        assertion_id, ledger_entry_id, entity_key, entity_type, display_name,
        identifiers, attributes, evidence_entry_ids
     ) values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)
     returning *`,
    [
      assertionId,
      entry.id,
      entity.entityKey,
      entity.entityType,
      entity.displayName,
      ledger.canonicalJson(entity.identifiers),
      ledger.canonicalJson(entity.attributes),
      entity.evidenceIds,
    ],
  );
  return rows[0];
}

async function assertRelationship(query, rel) {
  if (await existingRelationship(query, rel.subject, rel.relationshipType, rel.object)) return null;
  const assertionId = randomUUID();
  const sourceId = rel.sourceId || companiesHouse.SOURCE_ID;
  const entry = await ledger.appendEntry(query, {
    entryType: "relationship_assertion",
    sourceId,
    actor: ACTOR_SYSTEM,
    payload: {
      assertion_id: assertionId,
      relationship_type: rel.relationshipType,
      subject_entity_key: rel.subject,
      object_entity_key: rel.object,
      attributes: rel.attributes,
      evidence_entry_ids: rel.evidenceIds,
    },
  });
  const rows = await query(
    `insert into relationship_assertions (
        assertion_id, ledger_entry_id, relationship_type,
        subject_entity_key, object_entity_key, attributes, evidence_entry_ids
     ) values ($1, $2, $3, $4, $5, $6::jsonb, $7)
     returning *`,
    [
      assertionId,
      entry.id,
      rel.relationshipType,
      rel.subject,
      rel.object,
      ledger.canonicalJson(rel.attributes),
      rel.evidenceIds,
    ],
  );
  return rows[0];
}

async function proposeSimilarCompanyMerges(query) {
  const companies = await query(
    `select entity_key, display_name, evidence_entry_ids
     from entity_assertion_status
     where entity_type = 'company' and review_status <> 'reject'
     order by entity_key`,
  );
  const proposals = [];
  for (let i = 0; i < companies.length; i += 1) {
    for (let j = i + 1; j < companies.length; j += 1) {
      const left = companies[i];
      const right = companies[j];
      if (left.entity_key === right.entity_key) continue;
      if (!namesLookSimilar(left.display_name, right.display_name)) continue;
      const [a, b] = [left.entity_key, right.entity_key].sort();
      if (await mergeAlreadyRecorded(query, a, b)) continue;
      const evidenceIds = [...new Set([...(left.evidence_entry_ids ?? []), ...(right.evidence_entry_ids ?? [])].map(asNumber))].sort(
        (x, y) => x - y,
      );
      const entry = await ledger.appendEntry(query, {
        entryType: "merge_proposal",
        sourceId: companiesHouse.SOURCE_ID,
        actor: ACTOR_SYSTEM,
        payload: {
          left_entity_key: a,
          right_entity_key: b,
          reason: "Company names are similar after normalization. Company numbers differ.",
          evidence_entry_ids: evidenceIds,
        },
      });
      proposals.push(entry);
    }
  }
  return proposals;
}

async function screenWithOpenSanctions(query, subjects) {
  if (!subjects.length) {
    return { proposed_entities: 0, proposed_relationships: 0, sample_data: openSanctions.usingSampleData() };
  }
  const matchRecord = await openSanctions.matchEntities(
    subjects.map((subject) => ({
      schema: subject.schema,
      name: subject.name,
      company_number: subject.company_number,
      nationality: subject.nationality,
    })),
  );
  const evidence = await writeEvidence(query, matchRecord);
  let proposedEntities = 0;
  let proposedRelationships = 0;

  for (const match of openSanctions.flattenMatches(matchRecord)) {
    const result = match.result ?? {};
    const osId = String(result.id || "").trim();
    if (!osId) continue;
    const schema = String(result.schema || match.query?.schema || "Person");
    const entityType = schema === "Company" || schema === "Organization" ? "organization" : "person";
    const displayName = String(result.caption || result.id);
    const osKey = `opensanctions:${osId}`;
    const subject = subjects.find((item) => {
      if (item.schema === "Company") {
        return `Company:${String(item.company_number || "").toLowerCase()}` === match.query_id;
      }
      return `Person:${String(item.name || "").trim().toLowerCase()}` === match.query_id;
    });
    if (!subject) continue;

    const asserted = await assertEntity(query, {
      entityKey: osKey,
      entityType,
      displayName,
      identifiers: {
        opensanctions_id: osId,
        datasets: result.datasets ?? [],
      },
      attributes: {
        score: result.score ?? null,
        topics: result.properties?.topics ?? [],
        sample: matchRecord.sample,
        license: openSanctions.LICENSE,
        attribution: openSanctions.ATTRIBUTION,
      },
      evidenceIds: [asNumber(evidence.id)],
      sourceId: openSanctions.SOURCE_ID,
    });
    if (asserted) proposedEntities += 1;

    const rel = await assertRelationship(query, {
      relationshipType: "possible_sanctions_match",
      subject: subject.entity_key,
      object: osKey,
      attributes: {
        score: result.score ?? null,
        query_id: match.query_id,
        sample: matchRecord.sample,
      },
      evidenceIds: [asNumber(evidence.id)],
      sourceId: openSanctions.SOURCE_ID,
    });
    if (rel) proposedRelationships += 1;
  }

  return {
    proposed_entities: proposedEntities,
    proposed_relationships: proposedRelationships,
    sample_data: matchRecord.sample,
    evidence_id: asNumber(evidence.id),
  };
}

export async function seedSearch(query, searchText) {
  const search = await companiesHouse.searchCompanies(searchText);
  const searchEntry = await writeEvidence(query, search);
  const hits = search.body.items ?? [];
  let proposedEntities = 0;
  let proposedRelationships = 0;
  const screenSubjects = [];

  for (const hit of hits) {
    const number = String(hit.company_number ?? "").trim();
    if (!number) continue;
    const profile = await companiesHouse.fetchCompany(number);
    const officers = await companiesHouse.fetchOfficers(number);
    const profileEntry = await writeEvidence(query, profile);
    const officersEntry = await writeEvidence(query, officers);
    const companyKey = `company:${number.toUpperCase()}`;
    const companyName = String(profile.body.company_name || hit.title || number);
    const asserted = await assertEntity(query, {
      entityKey: companyKey,
      entityType: "company",
      displayName: companyName,
      identifiers: { company_number: number.toUpperCase() },
      attributes: {
        company_status: profile.body.company_status,
        date_of_creation: profile.body.date_of_creation,
        sample: profile.sample,
      },
      evidenceIds: [asNumber(searchEntry.id), asNumber(profileEntry.id)],
      sourceId: companiesHouse.SOURCE_ID,
    });
    if (asserted) proposedEntities += 1;
    screenSubjects.push({
      schema: "Company",
      name: companyName,
      company_number: number.toUpperCase(),
      entity_key: companyKey,
    });

    for (const officer of officers.body.items ?? []) {
      const name = String(officer.name ?? "").trim();
      if (!name) continue;
      const key = personKey(name);
      const person = await assertEntity(query, {
        entityKey: key,
        entityType: "person",
        displayName: name,
        identifiers: { name },
        attributes: { sample: officers.sample },
        evidenceIds: [asNumber(officersEntry.id)],
        sourceId: companiesHouse.SOURCE_ID,
      });
      if (person) proposedEntities += 1;
      const rel = await assertRelationship(query, {
        relationshipType: "officer_of",
        subject: key,
        object: companyKey,
        attributes: {
          officer_role: officer.officer_role,
          appointed_on: officer.appointed_on,
        },
        evidenceIds: [asNumber(officersEntry.id)],
        sourceId: companiesHouse.SOURCE_ID,
      });
      if (rel) proposedRelationships += 1;
      screenSubjects.push({
        schema: "Person",
        name,
        nationality: officer.nationality,
        entity_key: key,
      });
    }
  }

  const sanctions = await screenWithOpenSanctions(query, screenSubjects);
  proposedEntities += sanctions.proposed_entities;
  proposedRelationships += sanctions.proposed_relationships;

  const proposals = await proposeSimilarCompanyMerges(query);
  return {
    query: searchText.trim(),
    sample_data: search.sample || sanctions.sample_data,
    hits,
    search_evidence_id: asNumber(searchEntry.id),
    proposed_entities: proposedEntities,
    proposed_relationships: proposedRelationships,
    merge_proposals: proposals.length,
    opensanctions: {
      sample_data: sanctions.sample_data,
      evidence_id: sanctions.evidence_id ?? null,
      proposed_entities: sanctions.proposed_entities,
      proposed_relationships: sanctions.proposed_relationships,
    },
    chain: await ledger.verifyChain(query),
  };
}

export async function reviewQueue(query) {
  const entities = await query(
    `select * from entity_assertion_status
     where review_status in ('pending', 'defer')
     order by asserted_at, id`,
  );
  const relationships = await query(
    `select * from relationship_assertion_status
     where review_status in ('pending', 'defer')
     order by asserted_at, id`,
  );
  const merges = await query(
    `select le.*
     from ledger_entries le
     where le.entry_type = 'merge_proposal'
       and not exists (
         select 1 from merge_decisions md
         where md.left_entity_key = le.payload->>'left_entity_key'
           and md.right_entity_key = le.payload->>'right_entity_key'
           and md.decision in ('accept', 'reject')
       )
     order by le.id`,
  );
  return {
    entities: entities.map(jsonable),
    relationships: relationships.map(jsonable),
    merges: merges.map(jsonable),
  };
}

export async function decideAssertion(query, { targetKind, assertionId, decision, rationale }) {
  if (!["entity_assertion", "relationship_assertion"].includes(targetKind)) {
    throw new ServiceError("unknown assertion kind");
  }
  if (!["accept", "reject", "defer"].includes(decision)) {
    throw new ServiceError("decision must be accept, reject, or defer");
  }
  const note = String(rationale ?? "").trim() || `Analyst marked this ${decision}.`;
  const table = targetKind === "entity_assertion" ? "entity_assertions" : "relationship_assertions";
  const found = await query(`select assertion_id from ${table} where assertion_id = $1`, [assertionId]);
  if (!found.length) throw new ServiceError("assertion not found", 404);
  const decisionId = randomUUID();
  const entry = await ledger.appendEntry(query, {
    entryType: "review_decision",
    sourceId: "review_queue",
    actor: ACTOR_ANALYST,
    payload: {
      decision_id: decisionId,
      target_kind: targetKind,
      target_assertion_id: assertionId,
      decision,
      rationale: note,
    },
  });
  const rows = await query(
    `insert into review_decisions (
        decision_id, ledger_entry_id, target_kind, target_assertion_id,
        decision, rationale, decided_by
     ) values ($1, $2, $3, $4, $5, $6, $7)
     returning *`,
    [decisionId, entry.id, targetKind, assertionId, decision, note, ACTOR_ANALYST],
  );
  return jsonable(rows[0]);
}

export async function decideMerge(query, { proposalEntryId, decision, rationale, survivingEntityKey }) {
  if (!["accept", "reject", "defer"].includes(decision)) {
    throw new ServiceError("decision must be accept, reject, or defer");
  }
  const proposal = await ledger.getEntry(query, proposalEntryId);
  if (!proposal || proposal.entry_type !== "merge_proposal") {
    throw new ServiceError("merge proposal not found", 404);
  }
  const payload = typeof proposal.payload === "string" ? JSON.parse(proposal.payload) : proposal.payload;
  const left = payload.left_entity_key;
  const right = payload.right_entity_key;
  const note = String(rationale ?? "").trim() || `Analyst marked this merge ${decision}.`;
  let survivor = null;
  if (decision === "accept") {
    survivor = survivingEntityKey || left;
    if (survivor !== left && survivor !== right) {
      throw new ServiceError("surviving entity must be one side of the proposed merge");
    }
  }
  const evidenceIds = (payload.evidence_entry_ids ?? [proposalEntryId]).map(asNumber);
  const decisionId = randomUUID();
  const entry = await ledger.appendEntry(query, {
    entryType: "merge_decision",
    sourceId: "review_queue",
    actor: ACTOR_ANALYST,
    payload: {
      decision_id: decisionId,
      proposal_entry_id: proposalEntryId,
      left_entity_key: left,
      right_entity_key: right,
      decision,
      surviving_entity_key: survivor,
      rationale: note,
      evidence_entry_ids: evidenceIds,
    },
  });
  const rows = await query(
    `insert into merge_decisions (
        decision_id, ledger_entry_id, left_entity_key, right_entity_key,
        decision, surviving_entity_key, rationale, evidence_entry_ids, decided_by
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning *`,
    [decisionId, entry.id, left, right, decision, survivor, note, evidenceIds, ACTOR_ANALYST],
  );
  return jsonable(rows[0]);
}

async function acceptedMergeMap(query) {
  const rows = await query(
    `select left_entity_key, right_entity_key, surviving_entity_key
     from merge_decisions where decision = 'accept' order by id`,
  );
  const mapping = {};
  for (const row of rows) {
    mapping[row.left_entity_key] = row.surviving_entity_key;
    mapping[row.right_entity_key] = row.surviving_entity_key;
  }
  return mapping;
}

function canonicalKey(entityKey, merges) {
  const seen = new Set();
  let current = entityKey;
  while (merges[current] && !seen.has(current)) {
    seen.add(current);
    current = merges[current];
  }
  return current;
}

export async function graph(query) {
  const merges = await acceptedMergeMap(query);
  const entities = await query(
    "select * from entity_assertion_status where review_status = 'accept' order by display_name",
  );
  const relationships = await query(
    "select * from relationship_assertion_status where review_status = 'accept' order by id",
  );
  const nodes = {};
  for (const entity of entities) {
    const key = canonicalKey(entity.entity_key, merges);
    nodes[key] ??= {
      entity_key: key,
      entity_type: entity.entity_type,
      display_name: entity.display_name,
      assertion_ids: [],
      evidence_entry_ids: [],
    };
    nodes[key].assertion_ids.push(String(entity.assertion_id));
    nodes[key].evidence_entry_ids = [
      ...new Set([...nodes[key].evidence_entry_ids, ...(entity.evidence_entry_ids ?? []).map(asNumber)]),
    ].sort((a, b) => a - b);
  }
  const edges = [];
  for (const rel of relationships) {
    const source = canonicalKey(rel.subject_entity_key, merges);
    const target = canonicalKey(rel.object_entity_key, merges);
    if (!nodes[source] || !nodes[target] || source === target) continue;
    edges.push({
      assertion_id: String(rel.assertion_id),
      relationship_type: rel.relationship_type,
      source,
      target,
      attributes: rel.attributes,
      evidence_entry_ids: (rel.evidence_entry_ids ?? []).map(asNumber),
    });
  }
  return { nodes: Object.values(nodes), edges };
}

async function evidencePayloads(query, entryIds) {
  if (!entryIds.length) return [];
  const rows = await query(
    `select id, entry_id, recorded_at, retrieved_at, source_id, source_url,
            payload, payload_sha256, entry_hash, entry_type
     from ledger_entries
     where id = any($1::bigint[])
     order by coalesce(retrieved_at, recorded_at), id`,
    [entryIds],
  );
  return rows.map((row) => {
    const item = jsonable(row);
    const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
    item.excerpt = payload?.excerpt ?? null;
    item.sample = payload?.sample ?? null;
    return item;
  });
}

export async function entityEvidence(query, entityKey) {
  const merges = await acceptedMergeMap(query);
  const canonical = canonicalKey(entityKey, merges);
  const assertions = (await query("select * from entity_assertion_status where review_status = 'accept'")).filter(
    (row) => canonicalKey(row.entity_key, merges) === canonical,
  );
  const relationships = (
    await query("select * from relationship_assertion_status where review_status = 'accept'")
  ).filter((row) =>
    [canonicalKey(row.subject_entity_key, merges), canonicalKey(row.object_entity_key, merges)].includes(canonical),
  );
  if (!assertions.length) throw new ServiceError("accepted entity not found", 404);
  const evidenceIds = [
    ...new Set(
      [...assertions, ...relationships].flatMap((row) => (row.evidence_entry_ids ?? []).map(asNumber)),
    ),
  ].sort((a, b) => a - b);
  return {
    entity_key: canonical,
    display_name: assertions[0].display_name,
    entity_type: assertions[0].entity_type,
    assertions: assertions.map(jsonable),
    relationships: relationships.map(jsonable),
    evidence: await evidencePayloads(query, evidenceIds),
  };
}

export async function timeline(query) {
  const rows = await query(
    `select id, entry_id, entry_type, source_id, source_url, retrieved_at,
            recorded_at, actor, payload, entry_hash
     from ledger_entries
     where entry_type = 'evidence'
     order by coalesce(retrieved_at, recorded_at), id`,
  );
  return rows.map((row) => {
    const item = jsonable(row);
    const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
    item.excerpt = payload?.excerpt ?? null;
    item.sample = payload?.sample ?? null;
    return item;
  });
}

export async function achMatrix(query) {
  const evidence = await timeline(query);
  const rows = await query(
    "select payload from ledger_entries where entry_type = 'ach_judgment' order by id",
  );
  const judgments = {};
  const hypotheses = [];
  for (const row of rows) {
    const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
    if (payload.hypothesis && !hypotheses.includes(payload.hypothesis)) hypotheses.push(payload.hypothesis);
    judgments[`${payload.evidence_entry_id}::${payload.hypothesis}`] = payload.score;
  }
  if (!hypotheses.length) {
    hypotheses.push(
      "The two Northwind companies are the same legal entity.",
      "The two Northwind companies are separate legal entities.",
    );
  }
  const cells = [];
  for (const item of evidence) {
    for (const hypothesis of hypotheses) {
      cells.push({
        evidence_entry_id: item.id,
        hypothesis,
        score: judgments[`${item.id}::${hypothesis}`] ?? "unscored",
      });
    }
  }
  return { hypotheses, evidence, cells };
}

export async function recordAchJudgment(query, { evidenceEntryId, hypothesis, score }) {
  if (!["consistent", "inconsistent", "neutral"].includes(score)) {
    throw new ServiceError("score must be consistent, inconsistent, or neutral");
  }
  const cleaned = String(hypothesis ?? "").trim();
  if (!cleaned) throw new ServiceError("hypothesis is required");
  const entry = await ledger.getEntry(query, evidenceEntryId);
  if (!entry || entry.entry_type !== "evidence") {
    throw new ServiceError("ACH scores must cite an evidence ledger entry", 404);
  }
  const written = await ledger.appendEntry(query, {
    entryType: "ach_judgment",
    sourceId: "ach_matrix",
    actor: ACTOR_ANALYST,
    payload: {
      evidence_entry_id: evidenceEntryId,
      hypothesis: cleaned,
      score,
    },
  });
  return jsonable(written);
}

export async function buildReport(query, title, claims) {
  const rows = await query("select id from ledger_entries");
  const ledgerIds = new Set(rows.map((row) => asNumber(row.id)));
  try {
    return generateReport({ title, claims, ledgerIds });
  } catch (error) {
    if (error instanceof ReportError) throw error;
    throw error;
  }
}

export async function status(query) {
  const connectors = listConnectors();
  return {
    sample_data: connectors.some((connector) => connector.sample_data),
    source: connectors.map((connector) => connector.label).join(", "),
    connectors,
    companies_house_api_key: companiesHouse.describeConfiguredKeyShape(),
    chain: await ledger.verifyChain(query),
  };
}

export async function listLedger(query) {
  const rows = await query(
    `select id, entry_type, source_id, source_url, recorded_at, payload
     from ledger_entries order by id`,
  );
  return rows.map(jsonable);
}
