import {readFileSync} from "node:fs";
import {assess,validPolicy} from "../src/programPolicy.js";
const win={};
new Function("window",readFileSync(new URL("../config.js",import.meta.url),"utf8"))(win);
const nodes=win.LPM.verify["mainnet-beta"].filter(x=>x.startsWith("https://"));
export default async function handler(req,res){
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  const fail=status=>res.status(status).json({error:"Unable to assess these criteria."});
  if(req.method!=="POST"){res.setHeader("Allow","POST");return fail(405);}
  if(req.headers.origin && !["https://proofs.leanclient.app","https://leanclient.app"].includes(req.headers.origin))return fail(403);
  if(!/^application\/json(?:;|$)/i.test(req.headers["content-type"]||""))return fail(415);
  let input;
  try{
    const raw=typeof req.body==="string"?req.body:JSON.stringify(req.body);
    if(Buffer.byteLength(raw)>4096)return fail(413);
    input=JSON.parse(raw);
    if(!validPolicy(input))return fail(400);
  }catch{return fail(400);}
  try{return res.status(200).json(await assess(input,{nodes}));}
  catch{return fail(503);}
}
