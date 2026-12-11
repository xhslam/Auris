"use strict";
// Public production feed smoke: use the installed configuration as-is, and
// verify the actual downloaded installer and installed archive independently.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const net = require("node:net"), path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { chromium } = require("playwright"), yaml = require("yaml");
const old = "1.0.55", next = "1.0.56";
const publicAsset = "Auris-1.0.56-win-x64.exe";
const publicAssetHash = "737808e020852a1bb3d8360311eded408e5feb955901a39b4d1b649d6511d936";
const publicAssetSize = 134001914;
const publicManifestHash = "4c8e7a8ff9e4517670331b796b27204885e6cef45795702506e20e896cab23f8";
assert.equal(process.platform, "win32"); assert.equal(process.env.GITHUB_ACTIONS, "true");

const out = path.resolve("update-migration-evidence");
const result = {old, next, feed:"public production xhslam/Auris", phases:[], timeMs:{}};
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
 const candidateHash=(await fs.readFile("independent-archive.sha256","utf8")).trim().toLowerCase();
 assert.match(candidateHash,/^[0-9a-f]{64}$/);result.publishedArchiveSha256=candidateHash;
 const manifestFile=path.join("published","latest.yml");
 assert.equal(await hash(manifestFile),publicManifestHash);
 const manifest=yaml.parse(await fs.readFile(manifestFile,"utf8"));
 assert.equal(manifest.version,next);
 const expectedFile=manifest.files.find(file=>file.url===publicAsset);assert.equal(expectedFile.size,publicAssetSize);
 const pending=path.join(process.env.LOCALAPPDATA,"auris-updater","pending",publicAsset);
 assert.equal(await fs.access(pending).then(()=>true,()=>false),false,"clean runner must never have target pre-staged");
 const prodConfig=async config=>{
 const ch=await hash(config);const provider=yaml.parse(await fs.readFile(config,"utf8"));
 assert.equal(provider.provider,"github"); assert.equal(provider.owner.toLowerCase(),"xhslam");assert.equal(provider.repo.toLowerCase(),"auris");
 assert.equal(provider.url,undefined);assert.equal(provider.private,undefined);
 return ch;
 };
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
 const config=path.join(installation,"resources","app-update.yml");
 const oldFeed=await prodConfig(config);
 assert.equal(await fs.access(path.join(installation,"resources","dev-app-update.yml")).then(()=>true,()=>false),false);
 phase("official v1.0.55 shipped GitHub update feed confirmed unmodified");
 phase("exercise packaged note editor and save original state");
 sess=await attach(exe,root);let editor=await openNote(sess.page);await editor.locator("h1").click();await editor.press("End");await sess.page.keyboard.insertText(" "+marker);await sess.page.keyboard.press("Control+s");
 await until("editor save",30000,async()=>(await fs.readFile(note,"utf8")).includes(marker));const saved=await fs.readFile(note,"utf8");
 phase("check and download via the public GitHub feed in actual Settings UI");
 await sess.page.goto(sess.origin+"/settings?section=about#updates",{waitUntil:"domcontentloaded"});
 const check=sess.page.getByRole("button",{name:"立即检查",exact:true});
 const dl=sess.page.getByRole("button",{name:"下载更新",exact:true});
 const restart=sess.page.getByRole("button",{name:"重启并安装",exact:true});
 if(!(await dl.isVisible())){await check.waitFor({state:"visible",timeout:30000});await check.click();}
 const panel=sess.page.locator("#updates");
 const readUpdate=()=>sess.page.evaluate(async()=>{
  const s=await window.shadowingDesktop.updates.getState();
  return {status:s.status,next:s.updateInfo?.version,old:s.currentVersion,canInstallInPlace:s.canInstallInPlace};
 });
 await until("packaged updater failed to select public release "+next,100000,async()=>{
  const snapshot=await readUpdate();
  if(snapshot.status==="error"||snapshot.status==="stalled")throw Error("update status "+JSON.stringify(snapshot));
  return snapshot.status==="available"&&snapshot.next===next&&snapshot.old===old&&snapshot.canInstallInPlace===true;
 });
 await dl.waitFor({state:"visible",timeout:30000});
 const updateCardText=(await panel.locator(".auris-update__version").innerText({timeout:15000})).replace(/\s+/g," ").trim();
 assert(updateCardText.includes("新版本 "+next)&&updateCardText.includes("当前 "+old),"wrong selected update: "+updateCardText);
 result.discoveredUI=updateCardText;console.log("PUBLIC UPDATE CARD",updateCardText,JSON.stringify(await readUpdate()));const downloadAt=Date.now();await dl.click();
 await restart.waitFor({state:"visible",timeout:240000});result.timeMs.publicDownloadToReady=Date.now()-downloadAt;
 assert.equal(await hash(asar),oldHash,"merely downloading must not install");
 assert.equal(await prodConfig(config),oldFeed,"configuration must not change during public update");
 assert.equal((await fs.stat(pending)).size,publicAssetSize);
 assert.equal(await hash(pending),publicAssetHash);
 assert.equal(await hash(pending,"sha512"),expectedFile.sha512);
 result.verifiedPublicInstallerSha256=publicAssetHash;
 phase("downloaded NSIS byte-for-byte matches the official released installer");
 phase("explicit restart from application");
 const oldPid=sess.child.pid;const stamp=Date.now();await restart.click({noWaitAfter:true}).catch(e=>{if(!/closed|destroyed/i.test(String(e)))throw e});
 await until("old process did not exit",60000,()=>{try{process.kill(oldPid,0);return false}catch{return true}});
 phase("wait for identical installed bytes and actual automatic relaunch");
 await diagnose("previous-pid-exited");let lastStamp;
 await until("installer did not replace the registered application",360000,async()=>{const st=await fs.stat(asar);const stamp=st.size+"/"+st.mtimeMs;if(stamp===lastStamp)return false;const val=await hash(asar);lastStamp=stamp;return val===candidateHash;});
 result.timeMs.replace=Date.now()-stamp;const newPid=await until("installer did not automatically restore a real window",100000,()=>wins(exe).find(p=>p!==oldPid));
 const actualVersion=installedVersion(asar);assert.equal(actualVersion,next);assert.equal(await hash(asar),candidateHash);await prodConfig(config);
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
 result.success=true;phase("production public update verified");
 }catch(err){await diagnose("failure");result.noteIntact=(await fs.readFile(note,"utf8").catch(()=>"")).includes(marker);result.failure=String(err);console.error("PRIMARY ERROR",err);throw err;}finally{
 clearInterval(trace);
 await fs.writeFile(path.join(out,"result.json"),JSON.stringify(result,null,2));
 if(!result.success){const log=await fs.readFile(path.join(profile,"electron-startup.log"),"utf8").catch(()=>"");const selected=log.split(/\r?\n/).filter(l=>/updater:|app:before-quit|app:window-all-closed|main-window:close|createMainWindow:closed|second-instance/.test(l)).slice(-24).map(l=>l.replace(/https?:\/\/\S+/gi,"[url]").slice(0,320));console.log("Auris app diagnostics",JSON.stringify(selected));
 try{console.log("Process states",observation("state",exe));}catch(err){console.log("process diagnostics unavailable",String(err))}}
 console.log(JSON.stringify(result));await fs.writeFile(path.join(out,"result.json"),JSON.stringify(result,null,2));
 }
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
