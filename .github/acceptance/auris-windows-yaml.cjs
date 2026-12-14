'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const {createHash}=require('node:crypto')
const {performance}=require('node:perf_hooks')
const {_electron}=require(path.resolve('node_modules/playwright'))
const {expect}=require(path.resolve('node_modules/@playwright/test'))
const [exe,installer,out]=process.argv.slice(2,5).map(p=>path.resolve(p))
const variant=process.argv[5]||'candidate'
const errText='Nested mappings are not allowed in compact mappings'
const sibling=variant==='baseline'?'SKILL.md':'SKILL-crlf.md'
const primary='aaa-original.md'
const renamed='original-note-shine.md'
const brokenHead='---\r\nname: bureau\r\ndescription: Orientation for the bureau plugin — the records-office model, the roles: alpha\r\n---\r\n'
let brokenOriginal=brokenHead+'\r\n# Bureau reference\r\n\r\nIndependent-broken-note-body\r\n'
const marker='STILL EDITABLE'
if(variant==='baseline')brokenOriginal=brokenOriginal.replaceAll('\r\n','\n')
async function main(){
  assert.equal(process.platform,'win32')
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'auris-yaml-fixture-'))
  const vault=path.join(tmp,'vault'),userData=path.join(tmp,'profile')
  const report={variant,result:'failed',rendererErrors:[],checks:[],installerSha256:createHash('sha256').update(await fs.readFile(installer)).digest('hex')}
  if(variant==='baseline')assert.equal(report.installerSha256,'f01e6dcb45e694e0386ba37638e0e7a13a48a5aec6f3fe35f447f751263e397e')
  await Promise.all([fs.mkdir(out,{recursive:true}),fs.mkdir(userData,{recursive:true}),fs.mkdir(path.join(vault,'.shadowing','plugins'),{recursive:true})])
  await Promise.all([
    fs.writeFile(path.join(vault,primary),'# Original note\n\nHealthy note body\n'),
    fs.writeFile(path.join(vault,sibling),brokenOriginal,'utf8'),
    ...(variant==='baseline'?[]:[fs.writeFile(path.join(vault,'SKILL.md'),brokenOriginal.replaceAll('\r\n','\n'),'utf8')]),
    fs.writeFile(path.join(vault,'linker.md'),'# Linker\n\nReference [[aaa-original]].\n'),
    fs.writeFile(path.join(userData,'shadowing-desktop-config.json'),JSON.stringify({vaultPath:vault,knownVaultRoots:[vault],pluginsEnabled:{},mcp:{enabled:false,startOnLaunch:false}})),
  ])
  if(process.env.AURIS_MANY_NOTES==='1'){
    const buckets=Array.from({length:20},(_,i)=>path.join(vault,'archive','bucket-'+i))
    await Promise.all(buckets.map(d=>fs.mkdir(d,{recursive:true})))
    for(let i=0;i<9996;i+=125)await Promise.all(Array.from({length:Math.min(125,9996-i)},(_,j)=>fs.writeFile(path.join(buckets[(i+j)%20],'note-'+(i+j)+'.md'),'# Archive '+(i+j)+'\n')))
  }
  const env={...process.env,AURIS_PACKAGED_SMOKE:'1',AURIS_PACKAGED_SMOKE_USER_DATA:userData}
  for(const k of ['ELECTRON_RUN_AS_NODE','SHADOWING_DESKTOP_URL','GH_TOKEN','GITHUB_TOKEN','NODE_OPTIONS','NODE_PATH']) delete env[k]
  let app,page
  const rich=()=>page.locator('.ProseMirror[contenteditable=true]').first()
  const activePath=()=>page.locator('.notes-v2__document-path')
  const banner=()=>page.locator('.notes-v2__banner--error')
  const brokenPath=path.join(vault,sibling)
  const originalPath=path.join(vault,primary)
  const renamedPath=path.join(vault,renamed)
  const read=(file)=>fs.readFile(file,'utf8').catch(()=>null)
  const record=(label,started)=>report.checks.push({label,ms:Math.round(performance.now()-started)})
  const savePng=name=>page.screenshot({path:path.join(out,name+'.png'),timeout:5000})
  const select=async name=>{
    const sidebar=page.getByRole('complementary',{name:'笔记文件栏'})
    const search=sidebar.getByPlaceholder('筛选文件…')
    let row=page.locator('button[title$=" · '+name+'"]')
    if(!await row.isVisible()){
      if(!await search.isVisible())await sidebar.getByRole('button',{name:'筛选文件',exact:true}).click()
      await search.fill(name.replace(/\.md$/,''))
    }
    await row.click()
    await expect(activePath()).toHaveText(name)
  }
  const start=async expectedPath=>{
    app=await _electron.launch({executablePath:exe,args:['--user-data-dir='+userData],env,timeout:90000})
    const runtime=await app.evaluate(({app})=>({packaged:app.isPackaged,version:app.getVersion(),profile:app.getPath('userData')}))
    assert.equal(runtime.packaged,true)
    assert.equal(runtime.version,'1.0.59')
    assert.equal(path.resolve(runtime.profile).toLowerCase(),userData.toLowerCase())
    page=await app.firstWindow({timeout:90000})
    page.on('pageerror',e=>report.rendererErrors.push(String(e)))
    page.setDefaultTimeout(45000)
    if(!new URL(page.url()).pathname.startsWith('/notes'))await page.getByRole('link',{name:'本地笔记'}).click({timeout:75000})
    if(expectedPath)await expect(activePath()).toHaveText(expectedPath,{timeout:90000})
  }
  try{
    const t0=performance.now()
    await start(primary)
    await expect(rich()).toContainText('Healthy note body',{timeout:90000})
    record('ready to edit',t0)
    const startEdit=performance.now()
    await rich().locator('h1').filter({hasText:'Original note'}).click()
    await page.keyboard.press('End')
    await page.keyboard.type(' shine')
    await page.keyboard.press('Control+s')
    if(variant==='baseline'){
      await expect.poll(async()=>((await read(originalPath))??'').includes('Original note shine'),{timeout:20000}).toBe(true)
      await expect(banner()).toContainText(errText,{timeout:35000})
      assert.match(await read(originalPath),/# Original note shine/)
      assert.equal(await read(renamedPath),null)
      assert.equal(await read(brokenPath),brokenOriginal)
      await savePng('01-baseline-reproduced')
      report.reproduced=true
      record('original popup reproduced after disk save; title sync blocked',startEdit)
    }else{
      await expect(activePath()).toHaveText(renamed,{timeout:80000})
      assert.match(await read(renamedPath),/# Original note shine/)
      assert.equal(await read(originalPath),null)
      assert.equal(await read(brokenPath),brokenOriginal)
      assert.equal(await read(path.join(vault,'SKILL.md')),brokenOriginal.replaceAll('\r\n','\n'))
      assert.match(await read(path.join(vault,'linker.md')),/\[\[original-note-shine(?:\|[^\]]+)?\]\]/i)
      await expect(banner()).toHaveCount(0)
      await expect(page.getByText(errText,{exact:false})).toHaveCount(0)
      await savePng('01-healthy-title-sync')
      record('healthy rename, disk content and backlink survive unrelated YAML',startEdit)
      const startBroken=performance.now()
      await select(sibling)
      let editor=page.locator('.ProseMirror[contenteditable=true],.cm-content[contenteditable=true]').first()
      await expect(editor).toContainText('Independent-broken-note-body')
      if(await rich().isVisible())await rich().locator('p').filter({hasText:'Independent-broken-note-body'}).click()
      else await editor.locator('.cm-line').filter({hasText:'Independent-broken-note-body'}).click()
      await page.keyboard.press('End')
      await page.keyboard.type(' '+marker)
      await page.keyboard.press('Control+s')
      await expect.poll(async()=>((await read(brokenPath))??'').includes(marker),{timeout:20000}).toBe(true)
      const raw=await read(brokenPath)
      assert.ok(raw.startsWith(brokenHead),'malformed YAML fence and line endings must be preserved byte for byte')
      assert.match(raw,/Independent-broken-note-body STILL EDITABLE/)
      await savePng('02-broken-note-still-editable')
      await select(renamed)
      await app.close()
      app=null
      await start()
      await select(sibling)
      editor=page.locator('.ProseMirror[contenteditable=true],.cm-content[contenteditable=true]').first()
      await expect(editor).toContainText(marker)
      assert.equal(await read(brokenPath),raw)
      assert.deepEqual(report.rendererErrors,[])
      record('bad YAML note body saved and reopened; frontmatter bytes untouched',startBroken)
    }
    report.result='passed'
  }catch(e){report.error=String(e.stack||e);report.beforeFailure={original:await read(originalPath),renamed:await read(renamedPath),path:await activePath().textContent({timeout:1500}).catch(()=>null)};if(page)await savePng('failure').catch(()=>{});throw e}
  finally{
    await fs.writeFile(path.join(out,'result.json'),JSON.stringify(report,null,2))
    console.log('AURIS_YAML_INSTALLED '+JSON.stringify(report))
    if(app)await app.close().catch(()=>{})
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:250}).catch(()=>{})
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
