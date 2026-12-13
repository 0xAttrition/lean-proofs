// Standalone entries for the main domain. Reuse the same application, assets,
// account readers and signing paths as the existing Launch and Proofs sites.
import {readFile,writeFile} from "node:fs/promises";

const app=await readFile("dist/index.html","utf8");
const menu=[
  ["/","Swap"],["/pairs","Pairs"],["/#pools","Pools"],["/portfolio","Portfolio"],
  ["/stake","Stake"],["/launch","Launch"],["/presales","Presales"],["/proofs","Proofs"]
];
const additional=[
  ["/discover","Discover"],
  ["/bounties","Bounties"],["/invariants","Invariant proposals"],["/bounties/mine","My proof activity"],
  ["/agents","Agents"],["/docs","Docs"],["/checker","Checker"],["/treasury","Treasury"]
];
const nav=([href,label,view])=>`<a href="${href}"${view?' data-view="'+view+'"':""}>${label}</a>`;
for(const launch of [true,false]){
  const page=launch?"presales":"proofs";
  const title=(launch?"Presales":"Proof directory")+" · Lean Client";
  const description=launch?"Explore Solana presales, preview your allocation, create a sale and track your contributions.":"Explore program evidence, publish proofs or fund a Solana proof bounty.";
  const sub=launch ? [
    ["/presales","Presales","llist"],["/presales/new","Create presale","lnew"],
    ["/presales/mine","My presales","lmine"],["/presales/check","Checks","lcheck"]
  ] : [
    ["/proofs","Directory","dir"],["/bounties","Bounties","browse"],
    ["/invariants","Invariants","invariants"],["/directory/submit","Submit proof","free"]
  ];
  const header=`<nav class="tabs" aria-label="Main">
    ${menu.map(([href,label])=>`<a href="${href}"${href==="/"+page?' aria-current="page"':""}>${label}</a>`).join("")}
    <details class="more-nav"><summary>More</summary><div>
      ${[menu[1],menu[2],menu[3],menu[4],...additional].map(nav).join("")}
    </div></details></nav>`;
  const bar=`<div class="wrap client-sections"><nav class="section-nav" aria-label="${launch?"Presales":"Proofs"}">${sub.map(nav).join("")}</nav></div>`;
  const footer=launch? `<footer><div class="wrap"><span>Lean Client · Presales</span>
    <nav aria-label="More"><a href="/presales/check">What is checked</a><a href="/proofs">Proofs</a>
    <a href="/agents">Agents</a><a href="/docs">Docs</a><a href="https://github.com/Lean-Client/lean-launch" target="_blank" rel="noopener">GitHub</a></nav></div></footer>` : "";
  let html=app
    .replace('<html lang="en">','<html lang="en" class="client-site">')
    .replace(/<title>.*?<\/title>/,`<title>${title}</title>`)
    .replace(/(<meta (?:name="description"|property="og:description") content=")[^"]+"/g,'$1'+description+'"')
    .replace(/(<meta property="og:title" content=")[^"]+"/,'$1'+title+'"')
    .replace('content="Lean Proofs"','content="Lean Client"')
    .replace('content="https://proofs.leanclient.app/"','content="https://leanclient.app/'+page+'"')
    .replace('aria-label="Lean Proofs"','aria-label="Lean Client home"')
    .replace('<span>Lean Proofs</span>','<span>Lean Client</span>')
    .replace(/<nav class="tabs"[\s\S]*?<\/nav>/,header)
    .replace('</header>','</header>'+bar)
    .replaceAll('href="/#read"','href="/proofs#read"')
    .replaceAll('href="/#list"','href="/proofs#list"')
    .replaceAll('href="https://launch.leanclient.app/"','href="/presales"')
    .replaceAll('href="https://amm.leanclient.app"','href="/"')
    .replace(/(src|href)="\/(theme\.js|app\.js|ui\.css|config\.js|logo\.svg)"/g,'$1="/proof-assets/$2"');
  if (footer) html=html.replace(/<footer>[\s\S]*?<\/footer>/,footer);
  if (!html.includes('class="section-nav"') || !html.includes('src="/proof-assets/app.js"')) throw Error("Missing main site navigation or bundle");
  await writeFile("dist/client-"+page+".html",html);
}

// The unified agent hub links to both specialist references. Preserve MCP
// commands and server URLs in the examples, changing only site navigation.
for (const [section,file] of [["presales","agents"],["proofs","proof-agents"]]) {
  const html=(await readFile("dist/"+file+".html","utf8"))
    .replaceAll('href="/"', 'href="/'+section+'"')
    .replaceAll('href="/check"', 'href="/presales/check"')
    .replaceAll('href="https://proofs.leanclient.app/agents"','href="https://leanclient.app/agents/proofs"')
    .replaceAll('href="https://launch.leanclient.app/"','href="/presales"')
    .replaceAll('href="https://amm.leanclient.app/"','href="/"')
    .replace(/(src|href)="\/(theme\.js|(?:proof-)?agents\.js|proof-agents\.css|ui\.css|logo\.svg)"/g,'$1="/proof-assets/$2"');
  await writeFile("dist/client-agents-"+section+".html",html);
}
