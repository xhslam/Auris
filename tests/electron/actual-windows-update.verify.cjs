"use strict";
// Isolated official-installer regression. No install command is issued after
// clicking restart; the updater must replace the watched package AND relaunch it.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const net = require("node:net"), http = require("node:http"), path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { chromium } = require("playwright"), yaml = require("yaml");
const old = process.env.FROM_VERSION, next = process.env.TO_VERSION;
assert.equal(process.platform, "win32"); assert.equal(process.env.GITHUB_ACTIONS, "true");
assert(["1.0.55>1.0.56","1.0.56>1.0.57"].includes(old+">"+next));
const out = path.resolve("update-migration-evidence");
const result = {old, next, phases:[], requests:[], timeMs:{}};
const phase = name => { result.phases.push({name, at:Date.now()}); console.log("PHASE", name); };
// Preserve the normal signed-in Windows and PowerShell environment; no credentials, Actions service tokens or special Electron flags reach the product.
const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(ACTIONS_|GITHUB_|GH_|RUNNER_|AURIS_|ELECTRON_|NODE_OPTIONS|.*(?:TOKEN|PASSWORD|SECRET|CREDENTIAL|PRIVATE_KEY).*)/i.test(k)));
env.NEXT_TELEMETRY_DISABLED = "1";
async function hash(file,algo="sha256") {
 const h=crypto.createHash(algo); for await (const chunk of createReadStream(file)) h.update(chunk);
 return h.digest(algo==="sha512"?"base64":"hex");
}
async function until(label,ms,fn) {
 const end=Date.now()+ms; let last; do { try { const v=await fn(); if(v)return v; } catch(e) { last=e; } await sleep(450); } while(Date.now()<end);
 throw new Error(label+(last?": "+last.message:""));
}
const listen = (s,port=0) => new Promise((res,rej)=>s.once("error",rej).listen(port,"127.0.0.1",()=>res(s.address().port)));
const probe=path.join(process.env.RUNNER_TEMP,"AurisUpdateWindowProbe.exe");
const observation=(cmd,exe,...args)=>execFileSync(probe,[cmd,exe,...args.map(String)],{encoding:"utf8",timeout:18000}).trim();
const wins=exe=>observation("visible",exe).split(/\s+/).filter(Boolean).map(Number);
const installedVersion=archive=>{const asar=require("@electron/asar");asar.uncache(archive);return JSON.parse(asar.extractFile(archive,"package.json").toString("utf8")).version;};
async function attach(exe,root) {
 const s=net.createServer();const port=await listen(s);await new Promise(r=>s.close(r));
 const child=spawn(exe,["--remote-debugging-address=127.0.0.1","--remote-debugging-port="+port],{cwd:root,env,stdio:"ignore"});child.unref();
 let spawnError;child.on("error",e=>{spawnError=e;});const url="http://127.0.0.1:"+port;
 await until("renderer CDP unavailable",90000,async()=>{if(spawnError)throw spawnError;return (await fetch(url+"/json/version",{signal:AbortSignal.timeout(1500)})).ok});
 const browser=await chromium.connectOverCDP(url);const page=await until("packaged Auris page unavailable",90000,async()=> browser.contexts().flatMap(c=>c.pages()).find(p=>{try {const u=new URL(p.url());return u.hostname==="127.0.0.1"&&u.protocol==="http:"&&["/","/notes","/settings"].includes(u.pathname.replace(/\/$/,"")||"/");}catch{return false}}));
 await page.waitForLoadState("domcontentloaded");return {child,browser,page,origin:new URL(page.url()).origin};
}
async function openNote(page) {
  if (!new URL(page.url()).pathname.startsWith("/notes")) await page.getByRole("link", { name: "本地笔记", exact: true }).click({ timeout: 60_000 });
  const tree = page.getByRole("tree").first();
  const group = tree.getByRole("button", { name: "group-0", exact: true });
  await group.waitFor({ state: "visible", timeout: 30_000 });
  if (await group.getAttribute("aria-expanded") !== "true") await group.click();
  await tree.getByRole("button", { name: "note-0.md", exact: true }).click({ timeout: 15_000 });
  const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
  await editor.waitFor({ state: "visible", timeout: 30_000 });
  return editor;
}

async function main() {
 const root=await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,"auris-gate-"));
 const installation=path.join(root,"Auris"), exe=path.join(installation,"Auris.exe"), asar=path.join(installation,"resources","app.asar");
 // The launched-by-installer process has NO artificial profile/Playwright env.
 // Seed the ephemeral runner's real product profile without overwriting anything.
 const profile=path.join(process.env.APPDATA,"auris"), vault=path.join(root,"vault"), note=path.join(vault,"group-0","note-0.md");
 const marker="Windows migration marker "+next, afterMarker=" editable after restart "+next;
 await fs.mkdir(path.dirname(note),{recursive:true}); await fs.writeFile(note,"# Synthetic startup note 0\n",{flag:"wx"});
 await fs.mkdir(profile,{recursive:true});await fs.writeFile(path.join(profile,"shadowing-desktop-config.json"),JSON.stringify({vaultPath:vault,knownVaultRoots:[vault],pluginsEnabled:{},mcp:{enabled:false,startOnLaunch:false}}),{flag:"wx"});
 await fs.mkdir(out,{recursive:true});
 const filename="Auris-"+next+"-win-x64.exe", file=path.resolve("release",filename);
 const candidateHash=await hash("release/win-unpacked/resources/app.asar");
 const bytes=(await fs.stat(file)).size, sha512=await hash(file,"sha512");result.candidateAsarSha256=candidateHash;
 const manifest=yaml.stringify({version:next,files:[{url:filename,sha512,size:bytes}],path:filename,sha512,releaseDate:new Date().toISOString(),releaseNotes:"Private updater acceptance"});
 const server=http.createServer((req,res)=>{
 const pathname=new URL(req.url,"http://127.0.0.1").pathname;result.requests.push([req.method,pathname,Boolean(req.headers.range)]);
 if(pathname==="/latest.yml"){res.setHeader("Content-Type","text/yaml");return res.end(manifest);}
 if(pathname!=="/"+filename){res.statusCode=404;return res.end();}
 const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");const start=range?Number(range[1]):0,end=range&&range[2]?Number(range[2]):bytes-1;
 if(range){res.statusCode=206;res.setHeader("Content-Range","bytes "+start+"-"+end+"/"+bytes);} res.setHeader("Content-Length",end-start+1);res.setHeader("Accept-Ranges","bytes");res.setHeader("Content-Type","application/octet-stream");
 if(req.method==="HEAD")return res.end();createReadStream(file,{start,end}).on("error",e=>res.destroy(e)).pipe(res);
 });
 let sess, progress=0;
 async function diagnose(label){
  const elapsed=Date.now();let report;
  try{report=observation("report",exe);}catch(e){report=String(e);} 
  const paths=[installation,path.join(process.env.LOCALAPPDATA,"Programs","Auris"),path.join(process.env.ProgramFiles||"C:\\Program Files","Auris")];
  for(const row of String(report).split(/\r?\n/)){const m=/^REG .* install=(.+)$/.exec(row);if(m&&!paths.some(x=>x.toLowerCase()===m[1].trim().toLowerCase()))paths.push(m[1].trim());}
  const sites=[];for(const p of paths){const rd=await fs.readdir(p).catch(()=>null);if(!rd)continue;const ar=path.join(p,"resources","app.asar");const st=await fs.stat(ar).catch(()=>null);let matching=false;if(st&&p.toLowerCase()!==installation.toLowerCase())matching=(await hash(ar).catch(()=>""))===candidateHash;if(matching)result.alternateInstall=p; sites.push({dir:p,count:rd.length,resources:(await fs.readdir(path.join(p,"resources")).catch(()=>[])).length,archive:st?.size,matchingAlternate:matching});}
  const free={};for(const p of [root,process.env.LOCALAPPDATA]){try{const stat=await fs.statfs(p);free[path.parse(p).root]=Math.round(stat.bavail*stat.bsize/1024/1024)}catch{}}
  console.log("TRACE",JSON.stringify({label,at:elapsed,freeMiB:free,sites,report}));
 }
 function traceLoop(){let busy=false;return setInterval(()=>{if(busy)return; busy=true;diagnose("tick"+(++progress)).catch(()=>{}).finally(()=>{busy=false})},25000);}
 const trace=traceLoop();
 try{
 phase("install genuine baseline into registered per-user directory");assert(!installation.includes(" "));
 await diagnose("preinstall");const baseMS=Date.now();await new Promise((resolve,reject)=>{const child=spawn(path.resolve("baseline","Auris-"+old+"-win-x64.exe"),["/S","/D="+installation],{stdio:"inherit"});let settled=false;const timer=setTimeout(()=>{if(!settled)reject(new Error("baseline setup timeout, see native progress samples"))},360000);child.once("error",e=>{clearTimeout(timer);settled=true;reject(e)});child.once("exit",code=>{clearTimeout(timer);settled=true;code===0?resolve():reject(new Error("baseline installer exit code "+code))});});result.timeMs.baselineInstall=Date.now()-baseMS;
 phase("baseline installer returned; validate existing archive");
 const oldHash=await hash(asar);assert.notEqual(oldHash,candidateHash);
 const beforeVersion=installedVersion(asar);assert.equal(beforeVersion,old);phase("confirmed baseline version "+beforeVersion);await diagnose("installed-old");
 const port=await listen(server);const config=path.join(installation,"resources","app-update.yml");const original=yaml.parse(await fs.readFile(config,"utf8"));assert.equal(original.provider,"github");
 // Isolate discovery only; no signing/digest checks are changed or injected.
 await fs.writeFile(config,yaml.stringify({...original,owner:undefined,repo:undefined,provider:"generic",url:"http://127.0.0.1:"+port,useMultipleRangeRequest:false}));
 phase("exercise packaged note editor and save original state");
 sess=await attach(exe,root);let editor=await openNote(sess.page);await editor.locator("h1").click();await editor.press("End");await sess.page.keyboard.insertText(" "+marker);await sess.page.keyboard.press("Control+s");
 await until("editor save",30000,async()=>(await fs.readFile(note,"utf8")).includes(marker));const saved=await fs.readFile(note,"utf8");
 async function stage(ctx){
 await ctx.page.goto(ctx.origin+"/settings?section=about&check=1#updates",{waitUntil:"domcontentloaded"});
 const dl=ctx.page.getByRole("button",{name:"下载更新",exact:true});const restart=ctx.page.getByRole("button",{name:"重启并安装",exact:true});
 await until("in-app download/ready button missing",60000,async()=>await dl.isVisible()||await restart.isVisible());
 if(await dl.isVisible())await dl.click();
 await restart.waitFor({state:"visible",timeout:120000});assert.equal(await hash(asar),oldHash,"download must not install");
 return restart;
 }
 phase("discover and stage inside actual Settings UI");
 let restart=await stage(sess);
 if(old==="1.0.56"){
 phase("ordinary application quit does not apply the staged update");
 const pid=sess.child.pid;const gone=()=>{try{process.kill(pid,0);return false}catch{return true}};
 try{console.log("ORIGINAL MENU",observation("quitmenu",exe,pid));await until("File > Exit completion",11000,gone);result.ordinaryQuit="File > Exit";}catch(menuError){
 console.log("ordinary menu automation not available:",String(menuError));const stamp=Date.now();
 const cdp=await sess.browser.newBrowserCDPSession();await cdp.send("Browser.close").catch(e=>{if(!/closed|destroyed/i.test(String(e)))throw e;});await until("ordinary app quit",30000,gone);
 const log=await fs.readFile(path.join(profile,"electron-startup.log"),"utf8");assert(log.split(/\r?\n/).some(l=>/app:before-quit|app:window-all-closed/.test(l)&&Date.parse((l.match(/\[([^\]]+)\]/)||[])[1])>=stamp-100),"no graceful application quit evidence");result.ordinaryQuit="normal browser shutdown with app lifecycle";}
 await sleep(2500);assert.equal(await hash(asar),oldHash);
 sess=await attach(exe,root);restart=await stage(sess);
 }
 phase("explicit restart from application");
 const oldPid=sess.child.pid;const stamp=Date.now();await restart.click({noWaitAfter:true}).catch(e=>{if(!/closed|destroyed/i.test(String(e)))throw e});
 await until("old process did not exit",60000,()=>{try{process.kill(oldPid,0);return false}catch{return true}});
 phase("wait for identical installed bytes and actual automatic relaunch");
 await diagnose("previous-pid-exited");let lastStamp;
 await until("installer did not replace the registered application",360000,async()=>{const st=await fs.stat(asar);const stamp=st.size+"/"+st.mtimeMs;if(stamp===lastStamp)return false;const val=await hash(asar);lastStamp=stamp;return val===candidateHash;});
 result.timeMs.replace=Date.now()-stamp;const newPid=await until("installer did not automatically restore a real window",100000,()=>wins(exe).find(p=>p!==oldPid));
 const actualVersion=installedVersion(asar);assert.equal(actualVersion,next);
 result.autoRelaunch={differentPid:true,version:actualVersion,visibleWindow:true};result.timeMs.window=Date.now()-stamp;
 assert.equal(await fs.readFile(note,"utf8"),saved);
 phase("open the saved file in the automatically relaunched running application");
 const second=spawn(exe,[note],{env,cwd:root,stdio:"ignore"});second.unref();
 await until("normal file-open dispatch did not leave original relaunched app in control",10000,()=>{try{process.kill(second.pid,0);return false}catch{return true}});
 assert(wins(exe).includes(newPid));let realEdit=false;
 try{console.log("RELAUNCHED EDIT",observation("resumeedit",exe,newPid,marker,afterMarker));
 await until("UI accessibility save",8000,async()=>(await fs.readFile(note,"utf8")).includes(afterMarker));realEdit=true;result.editMethod="existing auto-relaunched window, OS file open and keyboard";
 }catch(e){console.log("UI accessibility did not identify editable heading:",String(e));}
 if(!realEdit){
  // The updater's normal relaunch has no automation flags: observe it first,
 // then close just its window normally and reopen with renderer-only CDP to verify editing.
 const handled=observation("quitmenu",exe,newPid);console.log("TARGET MENU",handled);
 await until("confirmed relaunched process did not close cleanly",40000,()=>{try{process.kill(newPid,0);return false}catch{return true}});
 phase("reopen exact installed version and verify preserved note is editable");
 sess=await attach(exe,root);editor=await openNote(sess.page);await editor.getByText(marker,{exact:false}).waitFor({timeout:25000});await editor.locator("h1").click();await editor.press("End");await sess.page.keyboard.insertText(afterMarker);await sess.page.keyboard.press("Control+s");await until("new build did not persist edit",30000,async()=>(await fs.readFile(note,"utf8")).includes(afterMarker));result.editMethod="fresh normal start after auto-relaunch, native File > Exit, packaged editor";
 }
 assert.equal((await fs.readFile(note,"utf8")).split(marker).length,2);
 assert.equal((await fs.readFile(note,"utf8")).split(afterMarker).length,2);
 assert(result.requests.some(([m,p])=>m==="GET"&&p==="/"+filename));result.success=true;phase("passed");
 }catch(err){await diagnose("failure");result.noteIntact=(await fs.readFile(note,"utf8").catch(()=>"")).includes(marker);result.failure=String(err);console.error("PRIMARY ERROR",err);throw err;}finally{
 clearInterval(trace);
 await fs.writeFile(path.join(out,"result.json"),JSON.stringify(result,null,2));
 if(!result.success){const log=await fs.readFile(path.join(profile,"electron-startup.log"),"utf8").catch(()=>"");const selected=log.split(/\r?\n/).filter(l=>/updater:|app:before-quit|app:window-all-closed|main-window:close|createMainWindow:closed|second-instance/.test(l)).slice(-24).map(l=>l.replace(/https?:\/\/\S+/gi,"[url]").slice(0,320));console.log("Auris app diagnostics",JSON.stringify(selected));
 try{console.log("Process states",observation("state",exe));}catch(err){console.log("process diagnostics unavailable",String(err))}}
 console.log(JSON.stringify(result));await fs.writeFile(path.join(out,"result.json"),JSON.stringify(result,null,2));server.closeAllConnections();server.close();
 }
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
