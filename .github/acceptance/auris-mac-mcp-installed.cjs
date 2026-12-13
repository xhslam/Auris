'use strict'
const assert=require('node:assert/strict')
const {spawn,execFileSync}=require('node:child_process')
const fs=require('node:fs/promises')
const {performance}=require('node:perf_hooks')
const {setTimeout:sleep}=require('node:timers/promises')
const path=require('node:path')
const os=require('node:os')
const net=require('node:net')
;(async()=>{
  assert.equal(process.platform,'darwin')
  assert.equal(process.env.GITHUB_ACTIONS,'true')
  assert.equal(process.env.GITHUB_REPOSITORY,'xhslam/Auris')
  const app=path.resolve(process.argv[2]), out=path.resolve(process.argv[3])
  const kind=process.argv[4] || 'baseline'
  assert.match(kind,/^(baseline|candidate)$/)
  const probe=path.resolve(process.argv[5])
  const exe=path.join(app,'Contents/MacOS/Auris')
  const entry=path.join(app,'Contents/Resources/app.asar/electron/auris-notes-mcp-server.mjs')
  await fs.access(exe)
  await fs.mkdir(out,{recursive:true})
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'auris-mcp-issued-'))
  const env={...process.env,HOME:home}
  for(const k of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','SHADOWING_DESKTOP_URL','GH_TOKEN','GITHUB_TOKEN','AURIS_PACKAGED_SMOKE','AURIS_PACKAGED_SMOKE_USER_DATA'])delete env[k]
  let child=null
  const report={kind,appVersion:execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',path.join(app,'Contents/Info.plist')],{encoding:'utf8'}).trim(),cases:[]}
  assert.equal(report.appVersion,'1.0.58')
  const count=(pid)=>Number(execFileSync(probe,[String(pid)],{encoding:'utf8',timeout:2500}).trim())
  const port=()=>new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
  const byId=(s,id)=>s.lines.find(x=>x?.id===id)
  const until=async(label,fn,ms=15000)=>{const end=performance.now()+ms;let err;while(performance.now()<end){try{const v=await fn();if(v)return v}catch(e){err=e}await sleep(100)}throw Error(label+' timed out'+(err?': '+err.message:''))}
  async function begin(args, extraEnv={}){
    const s=spawn(exe,args,{env:{...env,...extraEnv},cwd:home,stdio:['pipe','pipe','pipe']})
    child=s
    s.stdin.on('error',()=>{})
    s.lines=[];s.stderrText='';s.nonJson=0
    let pending=''
    s.stdout.on('data',buf=>{pending+=buf.toString('utf8');const lines=pending.split('\n');pending=lines.pop();for(const line of lines){if(!line.trim())continue;try{s.lines.push(JSON.parse(line))}catch{s.nonJson++}}})
    s.stderr.on('data',buf=>{s.stderrText=(s.stderrText+buf.toString('utf8')).slice(-2400)})
    await new Promise((res,rej)=>{s.once('spawn',res);s.once('error',rej)})
    return s
  }
  async function stop(s) {
    if (!s) return
    if(s.exitCode===null&&s.signalCode===null){s.stdin.end();await sleep(150)}
    if(s.exitCode===null&&s.signalCode===null)s.kill('SIGTERM')
    try {
      await until('child exited',()=>s.exitCode!==null||s.signalCode!==null,12000)
    } catch(error) {
      // Only teardown of the isolated test desktop is allowed to force quit.
      // MCP EOF itself is asserted separately in tools(), with exit code 0.
      s.kill('SIGKILL')
      await until('disposable desktop process reaped',()=>s.exitCode!==null||s.signalCode!==null,5000)
      report.desktopTeardownForced=(report.desktopTeardownForced||0)+1
    }
    child=null
  }
  const send=(s,message)=>s.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n')
  const init=s=>send(s,{id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'auris-release-canary',version:'1'}}})
  async function tools(s,prefix){
    const started=performance.now()
    const msg=await until('initialize handshake',()=>byId(s,1))
    assert.ok(msg.result?.serverInfo?.name)
    send(s,{method:'notifications/initialized'})
    send(s,{id:2,method:'tools/list',params:{}})
    const list=(await until('tools/list',()=>byId(s,2))).result?.tools
    assert.ok(list?.some(x=>x.name==='auris_session'))
    assert.equal(s.nonJson,0,'protocol stdout must not be polluted')
    assert.equal(count(s.pid),0,'headless launch unexpectedly opened an OS window')
    s.stdin.end()
    await until('stdio EOF shuts down MCP',()=>s.exitCode!==null,7000)
    assert.equal(s.exitCode,0)
    report.cases.push({name:prefix,protocol:true,toolCount:list.length,onScreenWindows:0,eofClean:true,elapsedMs:Math.round(performance.now()-started)})
    child=null
  }
  async function target(debug){
    const reply=await fetch('http://127.0.0.1:'+debug+'/json/list',{signal:AbortSignal.timeout(700)})
    const pages=await reply.json()
    return pages.find(x=>x.type==='page' && x.webSocketDebuggerUrl && !x.url?.startsWith('devtools:') && x.url!=='about:blank')
  }
  async function snapshot(debug, name){
    const page=await until('actual Electron UI renderer',()=>target(debug),4000)
    const i=await new Promise((resolve,reject)=>{
      const ws=new WebSocket(page.webSocketDebuggerUrl)
      const guard=setTimeout(()=>{ws.close();reject(Error('screenshot timed out'))},6000)
      ws.onopen=()=>ws.send(JSON.stringify({id:1,method:'Page.captureScreenshot',params:{format:'png'}}))
      ws.onmessage=({data})=>{const d=JSON.parse(data);if(d.id!==1)return;clearTimeout(guard);ws.close();d.result?.data?resolve(d.result.data):reject(Error('screenshot unavailable'))}
      ws.onerror=()=>{clearTimeout(guard);reject(Error('screenshot socket error'))}
    })
    await fs.writeFile(path.join(out,name),Buffer.from(i,'base64'))
  }
  try{
    let s=await begin([entry],{ELECTRON_RUN_AS_NODE:'1'})
    init(s); await tools(s,'legacy-env-present')
    for(let attempt=1;attempt<=2;attempt++){
      if(kind==='candidate'){
        s=await begin([entry])
        init(s); await tools(s,'legacy-env-missing-'+attempt)
      }else{
        const debug=await port()
        s=await begin([entry,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+debug])
        init(s)
        const n=await until('official env-stripped launch displayed an OS window',()=>count(s.pid),60000)
        assert.equal(byId(s,1),undefined)
        report.cases.push({name:'legacy-env-missing-'+attempt,protocol:false,onScreenWindows:n})
        await snapshot(debug,'official-unwanted-window-'+attempt+'.png').catch(e=>{report.screenshotError=String(e)})
        await stop(s)
      }
    }
    const debug=await port()
    s=await begin(['--remote-debugging-address=127.0.0.1','--remote-debugging-port='+debug])
    const n=await until('normal launch displayed an OS window',()=>count(s.pid),60000)
    report.cases.push({name:'ordinary-desktop-launch',onScreenWindows:n})
    await snapshot(debug,'normal-desktop.png').catch(e=>{report.screenshotError=String(e)})
    if (kind==='candidate') {
      // Use the same disposable desktop profile while its GUI is already open.
      // A legacy background launch must have its own successful protocol, not
      // route through second-instance or add a second desktop window.
      const desktop=s
      const priorWindows=count(desktop.pid)
      const helper=await begin([entry])
      try {
        init(helper); await tools(helper,'legacy-env-missing-desktop-already-open')
        assert.equal(desktop.exitCode,null)
        assert.equal(count(desktop.pid),priorWindows)
        report.cases.push({name:'existing-desktop-preserved',onScreenWindows:priorWindows})
        await snapshot(debug,'desktop-after-mcp.png').catch(e=>{report.screenshotError=String(e)})
      } finally {
        if(helper.exitCode===null&&helper.signalCode===null)await stop(helper)
        child=desktop
      }
      if(process.env.AURIS_ASSERT_STALE==='1'){
        const stale=path.join(home,'Obsolete Auris.app','Contents','Resources','app.asar','electron','auris-notes-mcp-server.mjs')
        const helper=await begin([stale])
        try {
          await until('stale MCP clean refusal',()=>helper.exitCode!==null,5000)
          assert.equal(helper.exitCode,1)
          assert.equal(helper.lines.length,0)
          assert.equal(helper.nonJson,0)
          assert.equal(desktop.exitCode,null)
          assert.equal(count(desktop.pid),priorWindows)
          report.cases.push({name:'stale-config-rejected-without-window',exit:helper.exitCode})
        } finally {
          if(helper.exitCode===null&&helper.signalCode===null)await stop(helper)
          child=desktop
        }
      }
    }
    await stop(s)
    report.result='passed'
  }catch(e){report.result='failed';report.error=String(e.stack??e);if(child?.stderrText)report.processStderr=child.stderrText;process.exitCode=1;}
  finally{
    await stop(child).catch(e=>{report.teardownError=String(e);process.exitCode=1})
    await fs.writeFile(path.join(out,'result.json'),JSON.stringify(report,null,2))
    console.log('AURIS_MCP_INSTALLED '+JSON.stringify(report))
    await fs.rm(home,{recursive:true,force:true})
  }
})().catch(e=>{console.error(e);process.exitCode=1})
