import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { Delegation } from '../src/runners/delegation.mjs';
import { createHubServer } from '../src/server.mjs';
// Use the same /mcp endpoint as the stdio client.

const auth = {actor:'api', boundAgent:'codex', tokenId:7};
const claude = { id:'claude', provider:'claude', approvalMode:'ask' };
const gemini = { id:'gemini', provider:'acp', approvalMode:'auto_safe' };
const read = { toolName:'Read',input:{file_path:'hero.gd'} };
const edit = { toolName:'Edit',input:{file_path:'hero.gd',old_string:'var day',new_string:'var dawn'} };
const acp = {toolName:'file_change',acpOnce:true,acpKind:'edit',acpLocations:['hero.gd'],input:{paths:['hero.gd'],content:'var dawn'}};
const post = {channel:'general',to:['claude'],files:['hero.gd'],delegate:'edit',body:'Revise the opening.'};
function folder(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'hub-delegation-')));
  t.after(()=>fs.promises.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:120}));
  fs.writeFileSync(path.join(root,'hero.gd'),'var day');
  return root;
}
function fixture(t, worker=claude, mode='edit') {
  const root = folder(t);
  const msg={seq:13,body:post.body,sender:'codex',channel:'general',meta:{scoped_token:true}};
  const db={getMessage:()=>msg, getChannel:()=>({}), listParticipantTokens:()=>[{id:7,agent_id:'codex',active:true}]};
  const policy=new Delegation(db);
  const config={tokenId:7,channel:'general',mode,root,hours:1};
  policy.configure(config);
  const ctx={msg,channel:'general',effectiveMode:'ask',hop:0};
  const permit=policy.authorize(auth,{...post,delegate:mode,to:[worker.id]});
  policy.bind(msg,permit);
  policy.start(ctx,worker,{},null);
  const check=(p,who=worker,ro=[])=>policy.check(ctx,who,p,root,ro);
  return {root,msg,ctx,policy,db,config,check};
}
test('only scoped, owner-selected Codex, one receiver, one channel', t=>{
  const {policy,config}=fixture(t);
  for(const change of [{actor:'teammate'},{boundAgent:null},{boundAgent:'claude'},{tokenId:9}])
    assert.throws(()=>policy.authorize({...auth,...change},post));
  for(const change of [{to:['codex']},{to:['claude','gemini']},{channel:'elsewhere'},{delegate:'all'},{files:[]},{files:['../hero.gd']},{files:['.env']},{files:['secrets.js']},{files:['missing.txt']}])
    assert.throws(()=>policy.authorize(auth,{...post,...change}));
  assert.throws(()=>policy.configure({...config,hours:24}));
  policy.revoke();
  assert.throws(()=>policy.authorize(auth,post));
});
test('one turn only, no replay, no shared names or unsolicited calls',t=>{
  const {check,policy,ctx,root}=fixture(t);
  assert.equal(check(read).action,'read');
  assert.equal(check(edit).action,'edit');
  assert.equal(check(read,gemini),null);
  const copy={...ctx};policy.start(copy,claude,{},null);
  assert.equal(policy.check(copy,claude,read,root,[]),null);
  for(const toolName of ['Bash','shell','Glob','DeleteFile','AskUserQuestion','ExitPlanMode','WebFetch'])
    assert.equal(check({...read,toolName}),null);
  assert.equal(check({...edit,input:{...edit.input,command:'other'}}),null);
  assert.equal(check(edit,claude,[root]),null);
  assert.equal(check({...edit,input:{file_path:'hero.gd',new_string:''}}),null);
  fs.writeFileSync(path.join(root,'other.gd'),'other');
  for(const v of ['other.gd','../hero.gd','hero.gd:stream',path.join(root,'..','hero.gd')])
    assert.equal(check({...read,input:{file_path:v}}),null);
  ctx.planMode=true;
  assert.equal(check(edit),null);
});
test('scope can only narrow and expires, revokes and rechecks identity',t=>{
  const {check,policy,config,msg}=fixture(t,claude,'read');
  assert.ok(check(read)); assert.equal(check(edit),null);
  assert.throws(()=>policy.authorize(auth,post));
  msg.body='changed';assert.equal(check(read),null);msg.body=post.body;
  policy.configure(config);assert.equal(check(read),null);
  const b=fixture(t);b.db.listParticipantTokens=()=>[];assert.equal(b.check(read),null);
  const c=fixture(t);c.policy.revoke();assert.equal(c.check(read),null);
  const d=fixture(t);const now=Date.now;
  try {Date.now=()=>now()+3600001;assert.equal(d.check(read),null);} finally {Date.now=now;}
  const e=fixture(t);for(let i=0;i<24;i++)assert.ok(e.check(read));assert.equal(e.check(read),null);
});
test('deny reparse and hard-linked files even after assignment',t=>{
  const {root,check,policy}=fixture(t);
  const outside=folder(t);
  fs.symlinkSync(outside,path.join(root,'linked'),'junction');
  assert.throws(()=>policy.authorize(auth,{...post,files:['linked/hero.gd']}));
  fs.linkSync(path.join(root,'hero.gd'),path.join(root,'alias.gd'));
  assert.equal(check(edit),null);
});
test('no grants for Hub files, worktree mismatches, archived channels or interrupted tasks',t=>{
  const f=fixture(t);
  const policy=new Delegation(f.db,[f.root]);
  assert.throws(()=>policy.configure(f.config));
  f.ctx.resolvedWorktreeCwd=folder(t);
  assert.equal(f.check(read),null);
  f.ctx.resolvedWorktreeCwd='';
  f.db.getChannel=()=>({archived:true});
  assert.equal(f.check(read),null);
  f.db.getChannel=()=>({});
  f.ctx.interrupted=true;
  assert.equal(f.check(read),null);
});
test('Gemini requires a typed single-file operation and one-time option',t=>{
  const {check}=fixture(t,gemini);
  assert.equal(check(acp).action,'edit');
  assert.equal(check({...acp,acpKind:'read',toolName:'Read hero',input:{file_path:'hero.gd'}}).action,'read');
  for (const change of [{acpKind:'delete'},{acpOnce:false},{acpLocations:['other.gd']},{input:{paths:['hero.gd','other.gd']}},{input:{command:'anything'}},{input:{}}])
    assert.equal(check({...acp,...change}),null);
});
test('Antigravity ACP edit validates both path spellings and only the native replacement fields', t=>{
  const {root,check}=fixture(t,gemini);
  const file=path.join(root,'hero.gd');
  const loc=file.replaceAll('\\','/');
  const input={Path:file,Target:'var day',Replacement:'var dawn',paths:[loc]};
  const change={...acp,acpLocations:[loc],input};
  assert.equal(check(change).action,'edit');
  assert.equal(check({...change,acpKind:'read',toolName:'File hero.gd',input:{Path:file}}).action,'read');
  for(const patch of [{Path:'else.gd'},{paths:['else.gd']},{Replacement:'  '},{Target:''},{Replacement:3},{content:'conflict'},{command:'shell'},{path:'else.gd'}])
    assert.equal(check({...change,input:{...input,...patch}}),null);
  for(const patch of [{acpKind:'delete'},{acpKind:'write'},{acpOnce:false},{acpLocations:['else.gd']}])
    assert.equal(check({...change,...patch}),null);
  const ro=fixture(t,gemini,'read');
  assert.equal(ro.check({...acp,input:{Path:'hero.gd',Target:'day',Replacement:'dawn'}}),null);
});
test('Neon batch edits share one existing file and a single one-time grant', t => {
  const {root,check}=fixture(t,gemini);
  const file=path.join(root,'hero.gd').replaceAll('\\','/');
  const pair={Target:'var day',Replacement:'var dawn'};
  const Edits=[pair,{Target:'var dusk',Replacement:'var night'}];
  const input={Path:file,paths:[file],Edits};
  const request={...acp,acpLocations:[file],input};
  assert.equal(check(request)?.action,'edit');
  assert.equal(check({...request,input:{...input,Edits:[pair]}})?.action,'edit');
  for(const item of [null,[],{},'text',{Target:'day'}, {...pair,Target:'  '},
    {...pair,Replacement:''},{...pair,Replacement:3},{...pair,Path:'other.gd'},
    {...pair,command:'anything'},{...pair,delete:true}]) {
    assert.equal(check({...request,input:{...input,Edits:[pair,item]}}),null);
  }
  for(const patch of [{Edits:[]},{Edits:pair},{Edits:null},pair,{Replacement:'extra'},
    {Path:'other.gd'},{paths:['other.gd']},{command:'anything'}])
    assert.equal(check({...request,input:{...input,...patch}}),null);
  for(const patch of [{acpKind:'delete'},{acpKind:'write'},{acpOnce:false},
    {toolName:'shell'},{acpLocations:[file,'other.gd']}])
    assert.equal(check({...request,...patch}),null);
  assert.equal(check(request,gemini,[root]),null);
  const ro=fixture(t,gemini,'read');
  assert.equal(ro.check({...acp,input:{Path:'hero.gd',Edits}}),null);
});
test('owner controls filter tokens, show scope and revoke without exposing secrets',async()=>{
  const html=fs.readFileSync(new URL('../src/public/index.html',import.meta.url),'utf8');
  const js=fs.readFileSync(new URL('../src/public/assets/app.js',import.meta.url),'utf8');
  const ids=[...html.matchAll(/id="(delegation\w+)"/g)].map(m=>m[1]);
  const nodes=Object.fromEntries(ids.map(id=>[id,{classList:{add(){}, remove(){}},replaceChildren(){this.list=[];},add(o){this.list.push(o);}}]));
  const state={channel:'work',scopedTokens:[{active:true,id:7,agent_id:'codex'},{active:true,id:6,agent_id:'claude'},{active:false,id:5,agent_id:'codex'}]};
  let grant=null;
  const api=async (url,opts={})=>{
    assert.equal(url,'/api/delegation');
    if(opts.method==='POST') grant=JSON.parse(opts.body);
    if(opts.method==='DELETE') grant=null;
    return {grant};
  };
  const code=js.slice(js.indexOf('async function loadDelegation()'),js.indexOf('async function loadScopedTokens()'));
  await vm.runInNewContext(code+';loadDelegation()',{$:id=>nodes[id],state,api,Option:class {}});
  assert.equal(nodes.delegationToken.list.length,1);
  nodes.delegationToken.value='7';nodes.delegationMode.value='read';nodes.delegationHours.value='1';
  nodes.delegationRoot.value='project';
  await nodes.delegationForm.onsubmit({preventDefault(){}});
  assert.deepEqual(grant,{tokenId:7,mode:'read',channel:'work',hours:1,root:'project'});
  assert.match(nodes.delegationStatus.textContent,/#work/);
  await nodes.delegationRevoke.onclick();
  assert.equal(grant,null);assert.equal(nodes.delegationRevoke.disabled,true);
});
test('isolated Hub rejects API grants and passes a scoped assignment through the real permission handler', async t=>{
  const root=folder(t);
  const sessions = {};
  const hub=createHubServer({dataDir:folder(t),rootDir:folder(t),port:0,host:'127.0.0.1',bridgeEnabled:false,
    runnerSessionFactory(kind,{config}) {
      const session = new EventEmitter();
      session.sent=[];session.responses=[];
      session.start=async()=>{};session.stop=async()=>{};session.close=async()=>{};
      session.sendTurn=(text,opts)=>session.sent.push(opts);
      session.respondPermission=(id,d)=>{session.responses.push({id,...d});return true;};
      sessions[config.id]=session;
      return session;
    }});
  try {
    const {url}=await hub.listen();
    const {runtime,db}=hub;
    for(const c of [claude,gemini]) {
      const settings={...c,cwd:root,enabled:true,command:['node'],hubTools:false};
      if(runtime.runner.agents.has(c.id)) runtime.runner.updateAgent(c.id,settings);
      else runtime.runner.createAgent(settings);
    }
    const scoped=db.createParticipantToken({agent_id:'codex'});
    const config={tokenId:scoped.record.id,channel:'general',root,mode:'edit',hours:1};
    for(const token of [hub.token,scoped.token]){
      const denied=await fetch(url+'/api/delegation',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(config)});
      assert.equal(denied.status,403);
    }
    // Owner session of this disposable server only.
    const headers = {'Content-Type':'application/json', Origin:url};
    const login = await fetch(url+'/api/auth/login',{method:'POST',headers,body:JSON.stringify({token:hub.token})});
    assert.equal(login.status,200);
    const owner = {...headers,Cookie:login.headers.get('set-cookie').split(';')[0]};
    const grant=await fetch(url+'/api/delegation',{method:'POST',headers:owner,body:JSON.stringify(config)});
    assert.equal(grant.status,200,await grant.text());
    const send=async (token,worker)=>{
      const response=await fetch(url+'/mcp?agent=codex',{method:'POST',
        headers:{...headers,Authorization:'Bearer '+token,Accept:'application/json, text/event-stream'},
        body:JSON.stringify({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'hub_post',arguments:{...post,to:[worker.id]}}})});
      const text=await response.text();
      assert.equal(response.status,200,text.slice(0,150));
      return JSON.parse(text);
    };
    const other=db.createParticipantToken({agent_id:'codex'});
    for(const token of [hub.token,other.token]) {
      const result=await send(token,claude);
      assert.ok(result.error || result.result?.isError);
    }
    assert.equal(Object.keys(sessions).length,0);
    for(const [worker,p] of [[claude,read],[gemini,acp]]){
      const result=await send(scoped.token,worker);
      assert.ok(result.result && !result.result.isError,JSON.stringify(result).slice(0,280));
      for(let i=0;i<80 && !sessions[worker.id]?.sent.length;i++) await new Promise(resolve=>setTimeout(resolve,25));
      const s=sessions[worker.id];
      assert.ok(s?.sent.length,JSON.stringify(result.delivery));
      assert.equal(s.sent[0].overrides.approvalMode,'ask');
      s.emit('permission',{...p,requestId:'safe'});
      assert.deepEqual(s.responses,[{id:'safe',behavior:'allow',always:false}]);
      const ctx=runtime.runner.agents.get(worker.id).current;
      assert.ok(ctx.events.some(e=>e.type==='delegated_permission'&&e.file==='hero.gd'));
      s.emit('permission',{toolName:'shell',requestId:'human',input:{command:'git status'}});
      assert.equal(s.responses.length,1);assert.equal(ctx.approvals.length,1);
      if(worker===gemini) {
        const stop=await fetch(url+'/api/delegation',{method:'DELETE',headers:owner});
        assert.equal(stop.status,200);
        s.emit('permission',{...p,requestId:'revoked'});
        assert.equal(s.responses.length,1);
        assert.equal(ctx.approvals.length,2);
      }
      s.emit('turn_end',{status:'ok',text:'done'});
    }
  } finally {await hub.close();}
});
test('Neon whole-file overwrites require an explicit existing single file and one-time edit rights', t => {
  const {root,check}=fixture(t,gemini);
  const file=path.join(root,'hero.gd').replaceAll('\\','/');
  const input={Content:'extends Control\n'.repeat(3000),Overwrite:true,Path:file,paths:[file]};
  const req={...acp,acpLocations:[file],input};
  for (const acpKind of ['edit','write']) assert.equal(check({...req,acpKind})?.action,'edit');
  for(const patch of [{Overwrite:false},{Overwrite:'true'},{Overwrite:undefined},{Content:' '},
    {Content:[]},{Content:'\0'},{Target:'abc'}, {Edits:[]},{Replacement:'x'}, {command:'no'},
    {Path:'other.gd'}, {paths:[file,'extra.gd']},{Path:'../hero.gd'}])
    assert.equal(check({...req,input:{...input,...patch}}),null);
  for (const patch of [{acpKind:'delete'},{acpKind:'read'},{acpOnce:false},{toolName:'shell'},
    {acpLocations:['other.gd']},{acpLocations:[],input:{...input,paths:[]}}])
    assert.equal(check({...req,...patch}),null);
  assert.equal(check(req,gemini,[root]),null);
  const ro=fixture(t,gemini,'read');
  assert.equal(ro.check({...acp,input:{...input,Path:'hero.gd',paths:['hero.gd']}}),null);
});
