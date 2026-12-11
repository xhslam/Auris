"use strict";
const assert=require("node:assert/strict"),net=require("node:http"),fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto"),os=require("node:os"),yaml=require("yaml");
const {_electron}=require("playwright");const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 assert.equal(process.platform,"darwin");const reqs=[];
 const dummy=Buffer.from("private test metadata: there is deliberately no installer");const sha512=crypto.createHash("sha512").update(dummy).digest("base64");
 const manifest=yaml.stringify({version:"1.0.57",files:[{url:"private-fixture.zip",sha512,size:dummy.length}],path:"private-fixture.zip",sha512,releaseDate:new Date().toISOString()});
 const server=net.createServer((req,res)=>{const p=new URL(req.url,"http://127.0.0.1").pathname;reqs.push(p);if(p==="/latest-mac.yml"){res.setHeader("Content-Type","text/yaml");res.end(manifest)}else{res.statusCode=404;res.end()}});
 await new Promise((resolve,reject)=>server.once("error",reject).listen(41765,"127.0.0.1",resolve));
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"auris-manual-"));const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|LANG|LC_.*|TMPDIR|HOME|USER|LOGNAME|SHELL|__CF.*)$/i.test(k)));
 const exe=path.resolve("release/mac-arm64/Auris.app/Contents/MacOS/Auris");
 let app;try{
 app=await _electron.launch({executablePath:exe,cwd:root,env:{...env,AURIS_PACKAGED_SMOKE:"1",AURIS_PACKAGED_SMOKE_USER_DATA:root},args:["--user-data-dir="+root],timeout:90000});
 assert.deepEqual(await app.evaluate(({app})=>[app.isPackaged,app.getVersion()]),[true,"1.0.56"]);
 const page=await app.firstWindow();await page.waitForURL(u=>u.hostname==="127.0.0.1"&&u.protocol==="http:",{timeout:90000});const origin=new URL(page.url()).origin;
 await page.evaluate(()=>localStorage.setItem("auris.updates.settings",JSON.stringify({autoCheckEnabled:true,checkFrequency:"startup",autoDownload:true,lastCheckTimestamp:null,skipVersion:null})));
 await page.goto(origin+"/settings?section=about#updates",{waitUntil:"domcontentloaded"});
 const manual=page.getByRole("button",{name:"打开发布页",exact:true});
 await page.getByText("跳过此版本",{exact:true}).waitFor({timeout:45000});await sleep(1000);
 const state=await page.evaluate(()=>window.shadowingDesktop.updates.getState());
 assert.equal(state.canInstallInPlace,false);assert.equal(state.status,"available");assert.equal(state.updateInfo.version,"1.0.57");
 assert(await manual.first().isEnabled());assert.equal(await page.getByRole("button",{name:"重启并安装",exact:true}).count(),0);assert.equal(await page.getByRole("button",{name:"下载更新",exact:true}).count(),0);
 const toggle=page.locator(".auris-update__row").filter({has:page.getByText("自动下载",{exact:true})}).getByRole("button");
 assert(await toggle.isDisabled());assert.equal(await toggle.getAttribute("aria-pressed"),"false");assert(await page.evaluate(()=>JSON.parse(localStorage.getItem("auris.updates.settings")).autoDownload));
 assert(reqs.includes("/latest-mac.yml"));assert(!reqs.some(p=>p.endsWith(".zip")));console.log("ADHOC_MAC: packaged 1.0.56 verified, OS capability false, 1.0.57 discovered, preference=true retained, effective switch=false, user-triggered Releases available, no staged download or install.");
 }finally{if(app)await Promise.race([app.close().catch(()=>{}),sleep(4000)]);server.closeAllConnections();server.close();}
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
