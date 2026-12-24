const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const api = fs.readFileSync(path.join(root, 'functions/api/tv/uploads.js'), 'utf8');
const client = fs.readFileSync(path.join(root, 'assets/js/tv-network.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'tv.html'), 'utf8');
new vm.Script(client);
const from = client.indexOf('  function youtubeVideoId');
const to = client.indexOf('  function isVideoUrl', from);
const sandbox = vm.createContext({ URL, escapeHtml: s => String(s).replace(/"/g, '&quot;'), sourceFromStoragePath: () => '' });
vm.runInContext(client.slice(from,to), sandbox);
const id = 'AbCdEfG1234';
const valid = 'https://www.youtube.com/watch?v=' + id;
for (const url of [valid, 'https://youtu.be/' + id + '?t=2', 'https://m.youtube.com/shorts/' + id, 'https://www.youtube.com/embed/' + id + '?autoplay=1']) {
  assert.equal(sandbox.youtubeVideoId(url), id);
  const row = { source_url: url };
  assert.equal(sandbox.videoSource(row), '');
  assert.equal(sandbox.embedSource(row), 'https://www.youtube.com/embed/' + id + '?autoplay=0&rel=0');
}
for (const url of ['https://youtube.com.evil.test/watch?v='+id, 'javascript:alert(1)', 'https://www.youtube.com@evil.test/watch?v='+id, 'http://www.youtube.com/watch?v='+id, 'https://youtu.be/'+id+'/extra', 'https://www.youtube.com:444/watch?v='+id, 'https://www.youtube.com/watch?v=invalid', 'https://evil.test/embed/'+id]) {
  assert.equal(sandbox.youtubeVideoId(url), '');
  assert.equal(sandbox.embedSource({iframe_url:url}), '');
}
assert.equal(sandbox.videoSource({source_url:'https://storage.example/test.mp4'}), 'https://storage.example/test.mp4');
let onClick;
const container={innerHTML:'',querySelector:()=>({addEventListener:(name,fn)=>{assert.equal(name,'click'); onClick=fn;}})};
sandbox.renderYoutubePrompt(container, sandbox.embedSource({source_url:valid}), 'Safe title');
assert(!container.innerHTML.includes('<iframe'));
assert(container.innerHTML.includes('Load YouTube player'));
onClick({stopPropagation(){}});
assert(container.innerHTML.includes('https://www.youtube.com/embed/'+id+'?autoplay=0'));
assert(!container.innerHTML.includes('allow="autoplay'));
assert(container.innerHTML.includes('noopener noreferrer'));
assert(html.includes('name="source_url"') && html.includes('name="rights_confirmed"'));
(async()=>{
  const {onRequestPost} = await import('data:text/javascript;base64,'+Buffer.from(api).toString('base64'));
  const env={SUPABASE_URL:'https://mock.supabase.invalid',SUPABASE_SERVICE_ROLE_KEY:'test-only-key'};
  const body={channel_slug:'faceless-animal-studios',title:'QA only',visibility:'public',source_url:valid,rights_confirmed:true};
  const owner={username:'jamespropane00',ph:'test-only-hash',account_id:'untrusted'};
  let calls=[],saved=null,validAccount=true,duplicate=false,channel=[];
  global.fetch=async(url,opts={})=>{
    const u=new URL(url); const p=u.pathname;
    calls.push([p,opts.method||'GET']);
    if(p.endsWith('/rpc/verify_member_password')) {
      assert.equal(opts.method,'POST');
      assert.equal(JSON.parse(opts.body).p_hash,'test-only-hash');
      return Response.json(validAccount);
    }
    if(p.endsWith('/member_accounts'))return Response.json([{id:'verified-id'}]);
    if(p.endsWith('/tv_channels'))return Response.json(channel);
    if(p.endsWith('/tv_uploads') && opts.method==='POST'){
      saved=JSON.parse(opts.body)[0];
      return Response.json([{...saved,id:'mock-id'}]);
    }
    if(p.endsWith('/tv_uploads'))return Response.json(duplicate ? [{id:'existing-id'}] : []);
    throw Error('Unexpected network call: '+p);
  };
  const req=(data,user=owner)=>onRequestPost({env,request:new Request('https://local.invalid/api/tv/uploads',{method:'POST',headers:{'content-type':'application/json',...(user?{'x-fas-user':JSON.stringify(user)}:{})},body:JSON.stringify(data)})});
  let r=await req(body);assert.equal(r.status,200);assert.equal((await r.json()).file_size,0);
  assert.equal(saved.storage_path,null);assert.equal(saved.file_size_bytes,0);assert.equal(saved.external_video_id,id);assert.equal(saved.account_id,'verified-id');assert.equal(saved.source_url,valid);
  assert(!calls.some(([p])=>p.includes('/storage/')||p.includes('/board_posts')||p.includes('/signal_posts')));
  for (const [data,user,status] of [[{...body,source_url:'https://evil.test/'+id},owner,400],[{...body,rights_confirmed:false},owner,400],[{...body,visibility:'private'},owner,400],[body,null,401],[body,{username:'jamespropane00'},401],[body,{...owner,username:'another'},403]]) {
    calls=[];r=await req(data,user);assert.equal(r.status,status);assert(!calls.some(([p,m])=>p.endsWith('/tv_uploads')&&m==='POST'));
  }
  validAccount=false;r=await req(body);assert.equal(r.status,401);validAccount=true;
  channel=[{id:'owned-other',username:'somebody-else'}];r=await req(body);assert.equal(r.status,403);channel=[];
  duplicate=true;calls=[];r=await req(body);assert.equal(r.status,200);assert.equal((await r.json()).already_linked,true);assert(!calls.some(([p,m])=>p.endsWith('/tv_uploads')&&m==='POST'));
  console.log('PASS: link validation, click-to-load/no autoplay, actual API handler mocked-auth/ownership gates, deduplication, zero storage and Board writes.');
})().catch(err=>{console.error(err);process.exitCode=1});
