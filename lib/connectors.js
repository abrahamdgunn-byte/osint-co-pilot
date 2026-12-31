/**
 * Phase 1 connector registry.
 *
 * Each connector collects free-source records and returns evidence envelopes.
 * The investigation service writes those envelopes to the ledger, then proposes
 * assertions for human review. Connectors never accept assertions themselves.
 */

import * as companiesHouse from "./companiesHouse.js";
import * as openSanctions from "./openSanctions.js";

export const CONNECTORS = Object.freeze({
  [companiesHouse.SOURCE_ID]: companiesHouse,
  [openSanctions.SOURCE_ID]: openSanctions,
});

export function getConnector(sourceId) {
  const connector = CONNECTORS[sourceId];
  if (!connector) {
    throw new Error(`unknown connector: ${sourceId}`);
  }
  return connector;
}

export function listConnectors() {
  return Object.values(CONNECTORS).map((connector) => ({
    source_id: connector.SOURCE_ID,
    label: connector.LABEL,
    sample_data: connector.usingSampleData(),
    license: connector.LICENSE,
    attribution: connector.ATTRIBUTION,
  }));
}

export { companiesHouse, openSanctions };
