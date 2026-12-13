import { ed25519 } from "@noble/curves/ed25519";
import * as M from "./market.js";
import { invariantMessage } from "./invariantMessage.js";
import { validAddress } from "./sponsor.js";

export function verifyProposal(p) {
  try {
    if (!validAddress(p?.author) || !validAddress(p.program) ||
        typeof p.signature !== "string" || p.signature.length > 88) return false;
    const sig = M.b58decode(p.signature);
    return sig.length === 64 && M.b58encode(sig) === p.signature &&
      ed25519.verify(sig,invariantMessage(p),M.key(p.author),{zip215:false});
  } catch { return false; }
}

// Called only after reviewRecord authenticates the checker and package.
// The URL, uploader and unsigned proposal status cannot identify the author.
export async function invariantCredit(api, statement, checked) {
  try {
    const {programId:program,statementHash:hash} = statement;
    const {record} = checked;
    if (!validAddress(program) || record.cluster !== "mainnet-beta" ||
        record.kind !== "preflight" || record.result !== "ok" || record.program !== program ||
        record.statement_hash !== hash || !/^[0-9a-f]{64}$/.test(hash) ||
        !/^[0-9a-f]{64}$/.test(checked.hash)) return null;
    const query = "invariants?program="+program+"&statement="+hash;
    const response = await api(query);
    if (response?.cluster !== record.cluster || !Array.isArray(response.proposals) ||
        response.proposals.length !== 1 || response.next != null) return null;
    const [p] = response.proposals;
    if (p?.program !== program || p.statement_hash !== hash ||
        p.preflight_hash !== checked.hash || !verifyProposal(p)) return null;
    return {author:p.author,href:"/"+query};
  } catch { return null; } // Attribution is optional and never gates either workflow.
}

export function showInvariantCredit(host, credit, free = false) {
  const link = document.createElement("a"), author = document.createElement("code");
  link.href = credit.href;
  link.className = "sb-link";
  link.textContent = "View signed invariant →";
  author.textContent = credit.author;
  const roles = document.createElement("p");
  roles.className = "sb-note";
  roles.textContent = free
    ? "The proposer gets credit for the invariant. You get proof credit on acceptance. Free submissions pay no SOL."
    : "This funds only the vault. To pay the author separately, open the signed invariant. The checker automatically awards the first qualifying proof in commitment order.";
  host.replaceChildren(link,document.createElement("br"),"Proposed by ",author,roles);
  host.hidden = false;
}
