// Standalone entries for the main domain. Reuse the same application, assets,
// account readers and signing paths as the existing Launch and Proofs sites.
import {readFile,writeFile} from "node:fs/promises";

// Hosted functions read config.js. Only the separate, domain-restricted
// browser configuration may enter dist. Local builds keep the placeholder.
const server=await readFile("config.js","utf8");
const browser=server.includes("__MAINNET_RPC__") ? server : await readFile("browser-config.js","utf8");
if (!server.includes("__MAINNET_RPC__") && (browser===server || browser.includes("__MAINNET_RPC__")))
  throw Error("A separate browser RPC is required for production.");
await writeFile("dist/config.js",browser);

const app=await readFile("dist/index.html","utf8");
const nav=([href,label,view])=>`<a href="${href}"${view?' data-view="'+view+'"':""}>${label}</a>`;
for(const launch of [true,false]){
  const page=launch?"presales":"proofs";
  const title=(launch?"Fair Launch":"Proof directory")+" · Lean Client";
  const description=launch?"Explore Fair Launches on Solana, preview your allocation, create a sale and track your contributions.":"Explore program evidence, publish proofs or fund a Solana proof bounty.";
  const sub=launch ? [
    ["/presales","Overview","llist"],["/presales/new","Create","lnew"],
    ["/presales/mine","My launches","lmine"],["/presales/check","Checks","lcheck"]
  ] : [
    ["/proofs","Directory","dir"],["/bounties","Bounties","browse"],
    ["/invariants","Invariants","invariants"],["/directory/submit","Submit proof","free"]
  ];
  const header=`<nav class="tabs" data-main-nav aria-label="Main">
      <a href="/" data-view="swap">Swap</a>
      <a href="/discover" data-view="discover">Discover</a>
      <a href="/presales" data-view="presales" class="nav-fair"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M2 18h20M5 21h14M6 15a6 6 0 0 1 12 0M12 2v3M3 6l2 2m16-2-2 2M2 13h1m18 0h1"/></svg>Fair Launch</a>
      <a href="/proofs" data-view="proofs">Proofs</a>
      <a href="/portfolio" data-view="portfolio" class="nav-account">Portfolio</a>
      <details class="lc-more">
        <summary>More <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary>
        <div class="nav-drawer">
          <a href="/portfolio" data-view="portfolio" class="nav-account-small"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M3 6h17v14H3zM3 6l13-4v4m5 6h-6v4h6z"/></svg>Portfolio</a>
          <section aria-label="Markets"><b>Markets</b><a href="/pairs" data-view="pairs"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M3 4v16h18M7 14l4-5 4 3 6-8M17 4h4v4"/></svg>New pairs</a><a href="/#pools" data-view="pools"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M4 11c0-2 3-6 5-9 2 3 5 7 5 9a5 5 0 1 1-10 0Zm10 9a4 4 0 0 0 6-4c0-2-2-5-3-7"/></svg>Pools</a><a href="/stake" data-view="stake"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M3 7l9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4"/></svg>Stake SOL</a><a href="/node" data-view="node"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M3 3h18v7H3zM3 14h18v7H3zM7 6.5h1M7 17.5h1"/></svg>Validator</a></section>
          <section aria-label="Build"><b>Build</b><a href="/launch" data-view="launch"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg>Launch</a><a href="/bounties" data-view="bounties"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M7 3h10v6a5 5 0 0 1-10 0V3Zm0 2H3v3c0 2 2 3 4 3m10-6h4v3c0 2-2 3-4 3m-5 3v6m-4 1h8"/></svg>Bounties</a><a href="/agents" data-view="agents"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M4 6h16v14H4zM12 2v4M8 11v2m8-2v2m-6 4h4"/></svg>Agents</a><a href="/docs" data-view="docs"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M6 4a3 3 0 0 1 3-2h10v18H9a3 3 0 0 1-3-3V4Zm0 13a3 3 0 0 1 3-3h10M10 7h5"/></svg>Docs</a></section>
        </div>
      </details>
    </nav>`.replace(`data-view="${page}"`,`data-view="${page}" aria-current="page"`);
  const bar=`<div class="wrap client-sections"><nav class="section-nav" aria-label="${launch?"Fair Launch":"Proofs"}">${sub.map(nav).join("")}</nav></div>`;
  const footer=launch? `<footer><div class="wrap"><span>Lean Client · Fair Launch</span>
    <nav aria-label="More"><a href="/presales/check">What is checked</a><a href="/proofs">Proofs</a>
    <a href="/agents">Agents</a><a href="/docs">Docs</a><a href="https://github.com/Lean-Client/lean-launch" target="_blank" rel="noopener">GitHub</a></nav></div></footer>` : `<footer><div class="wrap"><span>Lean Client · Proofs</span>
    <nav aria-label="Proof resources">
      <a href="/bounties/mine">My activity</a><a href="/checker">Checker</a><a href="/treasury">Treasury</a>
      <a href="/proofs#read">How to read proofs</a><a href="/agents">Agents</a><a href="/docs">Docs</a>
      <a href="https://github.com/Lean-Client/lean-proofs" target="_blank" rel="noopener">GitHub</a>
    </nav></div></footer>`;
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
    .replace('</head>', '<link rel="stylesheet" href="/s/navigation.css"></head>')
    .replace('</header>','</header>'+bar)
    .replaceAll('href="/#read"','href="/proofs#read"')
    .replaceAll('href="/#list"','href="/proofs#list"')
    .replaceAll('href="https://launch.leanclient.app/"','href="/presales"')
    .replaceAll('href="https://amm.leanclient.app"','href="/"')
    .replace(/(src|href)="\/(theme\.js|app\.js|ui\.css|config\.js|logo\.svg)"/g,'$1="/proof-assets/$2"');
  html=html.replace(/<footer>[\s\S]*?<\/footer>/,footer);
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
