const {spawn} = require("node:child_process");
const {once} = require("node:events");
const {mkdtempSync,writeFileSync,readFileSync,existsSync} = require("node:fs");
const path = require("node:path");
const {createInterface} = require("node:readline");
const {WebSocketServer} = require(require.resolve("ws",{paths:[process.cwd()]}));
const assert = require("node:assert/strict");
const exe = process.argv[2] || path.resolve(__dirname,"dist/electron");
const entry = process.argv[3] || path.resolve(__dirname,"dist/resources/app.asar/electron/auris-notes-mcp-server.mjs");

async function probe(mode,index){
 const dir = mkdtempSync(path.join(require("node:os").tmpdir(), "auris-bridge-case-"));
 const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/notes-mcp'});
 await once(server,'listening');
 const port = server.address().port;
 const discovery = path.join(dir,"port.json");
 const token = "fixture-only"; const clientToken = "a".repeat(64);
 writeFileSync(discovery,JSON.stringify({version:1,instance_id:"fixture",pid:process.pid,port,token}));
 const authCalls=[];
 server.on('connection', socket=>{
   let authed=false;
   socket.on('message',buf=>{
     const {id,method,params}=JSON.parse(buf.toString());
     authCalls.push(method);
     const send=result=>socket.send(JSON.stringify({jsonrpc:"2.0",id,result}));
     if (method==="auth") {
       authed = params.token===token && params.client_id==="codex" && params.client_token===clientToken;
       send({ok:authed});
     }
     else if(authed && method==="notes.mcp.session")send({vault:"synthetic-only",tabs:[]});
     else send({error:"not authorized"});
   });
 });
 const env = {...process.env, HOME:dir, XDG_CACHE_HOME:dir, XDG_CONFIG_HOME:dir, XDG_DATA_HOME:dir, AURIS_NOTES_MCP_PORT_FILE:discovery, AURIS_MCP_CLIENT_ID:"codex", AURIS_MCP_CLIENT_TOKEN:clientToken};
 delete env.ELECTRON_RUN_AS_NODE; delete env.AURIS_MCP_REEXEC;
 if(mode==="native")env.ELECTRON_RUN_AS_NODE="1";
 if(mode==="no-auth")delete env.AURIS_MCP_CLIENT_TOKEN;
 const t0=performance.now(); const since=()=>Math.round(performance.now()-t0);
 const child = spawn(exe,[entry,...(process.platform==="linux"?["--ozone-platform=headless","--disable-gpu"]:[])],{stdio:"pipe",env});
 const exit=once(child,"exit");
 const timer=setTimeout(()=>child.kill("SIGKILL"),9000);
 const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
 let stderr="";
 child.stderr.on("data",buf=>stderr+=buf.toString());
 let stdout="";
 async function request(id,method,params){
  child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
  if(id==null)return;
  const line=await lines.next();
  assert(!line.done,"premature close: "+stderr.slice(0,240));
  stdout+=line.value;
  const response=JSON.parse(line.value);
  assert.equal(response.id,id);
  assert(!response.error);
  return response.result;
 }
 try {
  const init=await request(1,"initialize",{protocolVersion:"2025-06-18",clientInfo:{name:"fixture",version:"1"},capabilities:{}});
  const initMs=since();
  assert.equal(init.serverInfo.name,"auris-notes");
  await request(undefined,"notifications/initialized",{});
  const tools=await request(2,"tools/list",{});
  assert.equal(tools.tools.length,9);
  let result;
  if(mode!=="connect-only"&&mode!=="burst"){
   result=await request(3,"tools/call",{name:"auris_session",arguments:{action:"get_state"}});
   if(mode==="no-auth"){
    assert.equal(result.isError,true);
    assert.deepEqual(authCalls,["auth"]);
   }else{
    assert(JSON.stringify(result).includes("synthetic-only"), JSON.stringify({result,authCalls}).slice(0,500));
    assert.deepEqual(authCalls,["auth","notes.mcp.session"]);
   }
  }
  if (mode==="burst") {
    // All requests are issued together on a fresh, separately authenticated connection below.
    assert.equal(authCalls.length,0);
    const ids=Array.from({length:8},(_,i)=>10+i);
    child.stdin.write(ids.map(id=>JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params:{name:"auris_session",arguments:{action:"get_state"}}})).join("\n")+"\n");
    const seen=new Set();
    for(let i=0;i<ids.length;i++){
      const line=await lines.next();
      assert(!line.done,"burst closed before all replies");
      stdout+=line.value;
      const response=JSON.parse(line.value);
      assert.ok(ids.includes(response.id)&&!seen.has(response.id),"mismatched or duplicate reply");
      seen.add(response.id);
      assert(!response.error && !response.result?.isError && JSON.stringify(response.result).includes("synthetic-only"),JSON.stringify(response));
    }
    assert.equal(authCalls.filter(m=>m==="auth").length,1);
    assert.equal(authCalls.filter(m=>m==="notes.mcp.session").length,8);
  }
  assert(!stdout.includes(token) && !stdout.includes(clientToken) && !stderr.includes(clientToken));
  const beforeEOF=since();
  child.stdin.end();
  let timeout=false;
  const kill=setTimeout(()=>{timeout=true;child.kill("SIGKILL")},2200);
  const [code,signal]=await exit;
  clearTimeout(kill);
  assert.equal(timeout,false,"MCP lingered after stdin EOF");
  assert.equal(code,0,"MCP exited with error");
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(server.clients.size,0,"bridge socket remained open after client exit");
  console.log(JSON.stringify({mode,index,pid:child.pid,initMs,tools:tools.tools.length,authCalls,timeout,code,signal,exitAfterEOF:since()-beforeEOF,bytes:stdout.length,stderrSingleton:stderr.includes("singleton"),appState:existsSync(path.join(dir,"auris","Local State"))}));
 }finally{
  clearTimeout(timer);
  if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");
  for(const client of server.clients)client.terminate();server.close();
  require("node:fs").rmSync(dir,{recursive:true,force:true});
 }
}
(async()=>{for(const [i,mode] of (process.env.CASES||"connect-only native missing no-auth burst burst").split(" ").entries()) await probe(mode,i);})().catch(e=>{console.error(e.stack);process.exitCode=1});
