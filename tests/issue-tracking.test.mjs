import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

test('issue reports honor the cooldown, including queued reports and slow logging requests', async () => {
  const source = await readFile(new URL('../frontend/lib/errorTracking.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}});
  let time = 1000, posts = 0;
  const listeners = [], storage = new Map();
  const window = {
    location:{ href:'https://app.test/',pathname:'/' }, screen:{width:100,height:100},
    addEventListener:(name,fn)=>{if(name==='error')listeners.push(fn);},
    async fetch(url) {
      assert.equal(url,'/api/internal/issue-logs');
      posts++;
      time+=3500;
      return new Response(null,{status:posts===1?429:200,headers:{'Retry-After':'12'}});
    }
  };
  const exports = {};
  runInNewContext(outputText,{ exports, window, navigator:{userAgent:'Chrome'}, Request, Date:class extends Date {static now(){return time;}},
    localStorage:{ getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v) }, setTimeout:()=>{},
    require:name=>name==='react'?{default:{Component:class {}}}:{createClient:()=>({auth:{getSession:async()=>({data:{session:null}})}})},
    fetch:(...args)=>window.fetch(...args) });
  exports.initIssueTracking();
  exports.initIssueTracking();
  assert.equal(listeners.length,1);
  for(const message of ['first','second','third']) listeners[0]({message});
  await new Promise(setImmediate);
  assert.equal(posts,1);
  time+=11999;
  listeners[0]({message:'during cooldown'});
  await new Promise(setImmediate);
  assert.equal(posts,1);
  time++;
  listeners[0]({message:'after cooldown'});
  await new Promise(setImmediate);
  assert.equal(posts,2);
});
