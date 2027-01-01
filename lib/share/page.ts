/**
 * The page a visitor opens from a shared link, and the two scripts it runs. The page is sent with `sandbox allow-scripts`, so it
 * has no origin of its own, no cookies and no storage of the phone app. Its scripts are allowed by hash only. A board is shown in
 * its own sandboxed frame, whose script only reports clicks, keys and swipes to this page. Everything is shown with textContent.
 */
import { createHash } from 'node:crypto';
import { BRIDGE_SOURCE } from '@/lib/codesign/bridge';
import { FORWARD_SOURCE, frameCsp, playerSource } from './player';

const sri = (text: string) => `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;
/** The player (bridge and forwarder) as text for the page. Its frames allow exactly the two scripts, by hash. */
const PLAYER_TEXT = playerSource(frameCsp([sri(BRIDGE_SOURCE), sri(FORWARD_SOURCE)]));

const hash = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** The visitor page's own style. Short, plain, with room for a phone. */
export const PAGE_STYLE = `
:root{color-scheme:light dark;--ink:#1d1d1f;--paper:#f6f6f4;--line:#d0d0cc;--accent:#1f5fbf;--muted:#5b5b58}
@media (prefers-color-scheme:dark){:root{--ink:#eceae4;--paper:#171716;--line:#3a3a37;--accent:#7fb0ff;--muted:#a3a39c}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
header{padding:12px 16px 4px}
h1{font-size:1.25rem;margin:0 0 4px;overflow-wrap:anywhere}
.note{margin:0;color:var(--muted);font-size:.9rem}
main{padding:8px 16px 32px;max-width:980px;margin:0 auto}
#stage{position:relative;width:100%;height:min(70vh,640px);border:1px solid var(--line);border-radius:8px;overflow:hidden;background:#fff;touch-action:pan-y}
#box{position:absolute;left:0;top:0}
#frame{position:absolute;left:0;top:0;border:0;background:#fff;transform-origin:0 0}
nav{display:flex;align-items:center;justify-content:center;gap:12px;margin:12px 0}
nav button{font:inherit;min-width:44px;min-height:44px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--ink);cursor:pointer}
nav button:disabled{opacity:.4;cursor:default}
nav button:focus-visible,textarea:focus-visible,input:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#pos{min-width:8em;text-align:center;color:var(--muted)}
#msg{min-height:1.4em;color:var(--muted);margin:6px 0 0}
#msg.bad{color:#b3261e}
h2{font-size:1.05rem;margin:24px 0 8px}
#form label{display:block;margin:0 0 10px;font-size:.9rem}
input,textarea{display:block;width:100%;margin-top:4px;font:inherit;padding:8px;border:1px solid var(--line);border-radius:6px;background:transparent;color:var(--ink)}
textarea{min-height:96px;resize:vertical}
#form button{font:inherit;min-height:44px;padding:0 18px;border:0;border-radius:8px;background:var(--accent);color:var(--paper);cursor:pointer}
form button:disabled{opacity:.5}
#list{list-style:none;padding:0;margin:12px 0 0}
#list li{border-top:1px solid var(--line);padding:10px 0}
#list .from{margin:0 0 4px;color:var(--muted);font-size:.85rem;overflow-wrap:anywhere}
#list .body{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.empty{color:var(--muted)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
`;

/**
 * The board frame's script. It only tells the page what the person did inside the board: a click on a link to another board,
 * a key press, or a swipe. It reads nothing and changes nothing.
 */
/** The forwarder every frame runs (keys and swipes to this page). The board play rules are in lib/codesign/bridge.ts. */
export const BOARD_SCRIPT = FORWARD_SOURCE;

/** The visitor page's script. It fetches the shared copy with the key from the address's #, and shows one board at a time. */
export const PAGE_SCRIPT = [
  "(function(){",
  "'use strict';",
  PLAYER_TEXT,
  "var port=null;",
  "var parts=location.pathname.split('/');",
  "var id=parts[2]||'';",
  "var key=(location.hash||'').slice(1);",
  "var base='/d/'+id;",
  "var boards=[],current=0,shared=null,pendingRef=null;",
  "var $=function(s){return document.querySelector(s);};",
  "var frame=$('#frame'),stage=$('#stage'),pos=$('#pos'),prev=$('#prev'),next=$('#next'),msg=$('#msg');",
  "function say(text,bad){msg.textContent=text||'';msg.className=bad?'bad':'';}",
  "function headers(extra){var h={'x-share-key':key};if(extra)for(var k in extra)h[k]=extra[k];return h;}",
  // The frame is no taller than the tallest board needs at this width, so a wide board on a phone has no empty space under it. One
  // height for all boards: the buttons under it stay in place from board to board.
  "function room(){stage.style.height='';if(document.fullscreenElement)return;var full=stage.clientHeight,wide=stage.clientWidth,need=0;boards.forEach(function(b){var s=wide/b.w;need=Math.max(need,b.h*(b.kind==='screen'?s:Math.min(s,1)));});if(need<full)stage.style.height=Math.ceil(need+stage.offsetHeight-full)+'px';}",
  "function fit(){if(!boards.length)return;room();var b=boards[current];var web=b.kind==='screen';var s=web?stage.clientWidth/b.w:Math.min(stage.clientWidth/b.w,stage.clientHeight/b.h,1);var h=b.h*s;var box=$('#box');box.style.width=(b.w*s)+'px';box.style.height=h+'px';box.style.left=Math.max(0,(stage.clientWidth-b.w*s)/2)+'px';box.style.top=(web?0:Math.max(0,(stage.clientHeight-h)/2))+'px';stage.style.overflowY=web?'auto':'hidden';frame.style.width=b.w+'px';frame.style.height=b.h+'px';frame.style.transform='scale('+s+')';}",
  "function show(index){if(!boards.length)return;current=Math.max(0,Math.min(boards.length-1,index));var b=boards[current];",
  "  var css=shared.css||'';",
  "  frame.onload=function(){var ch=new MessageChannel();port=ch.port1;port.onmessage=function(ev){handleFrame(ev.data);};frame.contentWindow.postMessage({v:1,type:'init'},'*',[ch.port2]);port.postMessage({v:1,type:'play',on:true});};",
  "  frame.srcdoc=cdxBoardDocument(b,shared.states||[],css);",
  "  frame.title=b.name||'Board';",
  "  pos.textContent=(current+1)+' of '+boards.length+' · '+(b.name||'');",
  "  prev.disabled=current===0;next.disabled=current===boards.length-1;",
  "  fit();renderComments();",
  "}",
  "function renderComments(){var list=$('#list');list.textContent='';var shown=(window.__comments||[]);",
  "  if(!shown.length){var e=document.createElement('li');e.className='empty';e.textContent='No comments yet.';list.appendChild(e);return;}",
  "  shown.forEach(function(c){var li=document.createElement('li');var from=document.createElement('p');from.className='from';",
  "    var where=c.board?' · on '+((boards.filter(function(b){return b.id===c.board;})[0]||{}).name||'a board'):'';",
  "    from.textContent='From the link · visitor: '+c.name+where+' · '+new Date(c.at).toLocaleString('en-AU');",
  "    var body=document.createElement('p');body.className='body';body.textContent=c.text;li.appendChild(from);li.appendChild(body);list.appendChild(li);});",
  "}",
  "function loadComments(){return fetch(base+'/comments',{credentials:'omit',cache:'no-store',headers:headers()}).then(function(r){return r.ok?r.json():null;}).then(function(j){if(j){window.__comments=j.comments;renderComments();}});}",
  "function boardIndex(bid){for(var i=0;i<boards.length;i++)if(boards[i].id===bid)return i;return -1;}",
  "window.addEventListener('message',function(ev){",
  "  if(ev.source!==frame.contentWindow)return;",
  "  var d=ev.data||{};",
  "  if(d.type==='share-board'){var i=boardIndex(String(d.board));if(i>=0)show(i);return;}",
  "  if(d.type==='share-key'||d.type==='share-swipe'){}",
  "  if(d.type==='share-key')return press(String(d.key));",
  "  if(d.type==='share-swipe'){if(Math.abs(d.dx)>40&&Math.abs(d.dx)>Math.abs(d.dy)*1.5)return press(d.dx<0?'ArrowRight':'ArrowLeft');}",
  "});",
  "function press(k){",
  "  if(k==='ArrowRight'||k==='PageDown'||k===' ')show(current+1);",
  "  else if(k==='ArrowLeft'||k==='PageUp'||k==='Backspace')show(current-1);",
  "  else if(k==='Home')show(0);else if(k==='End')show(boards.length-1);",
  "}",
  "function isControl(t){return !!t&&(/^(BUTTON|INPUT|TEXTAREA|SELECT|A|LABEL|SUMMARY)$/.test(t.tagName)||!!t.isContentEditable);}",
  "document.addEventListener('keydown',function(e){if(isControl(e.target))return;press(e.key);});",
  "prev.addEventListener('click',function(){show(current-1);});",
  "next.addEventListener('click',function(){show(current+1);});",
  "function handleFrame(d){if(!d||typeof d!=='object')return;if(d.type!=='press')return;if(d.do==='go'){var i=boardIndex(String(d.board));if(i>=0)show(i);}else if(d.do==='back')show(current-1);}",
  "window.addEventListener('resize',fit);",
  "document.addEventListener('fullscreenchange',fit);",
  "$('#full').addEventListener('click',function(){if(stage.requestFullscreen)stage.requestFullscreen();});",
  "$('#send').addEventListener('click',function(e){",
  "  e.preventDefault();var send=$('#send');var text=$('#text').value;",
  "  if(!pendingRef){var bytes=new Uint8Array(12);crypto.getRandomValues(bytes);pendingRef=Array.prototype.map.call(bytes,function(b){return ('0'+b.toString(16)).slice(-2);}).join('');}",
  "  send.disabled=true;say('Sending…');",
  "  fetch(base+'/comments',{method:'POST',credentials:'omit',cache:'no-store',headers:headers({'content-type':'application/json'}),",
  "    body:JSON.stringify({text:text,name:$('#name').value,board:boards[current]?boards[current].id:undefined,ref:pendingRef})})",
  "  .then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j};});})",
  "  .then(function(x){if(x.ok){pendingRef=null;$('#text').value='';say('Thanks. Your comment was sent.');return loadComments();}say((x.j&&x.j.error&&x.j.error.message)||'That did not send. Try again.',true);})",
  "  .catch(function(){say('That did not send. Check the connection and try again.',true);})",
  "  .then(function(){send.disabled=false;});",
  "});",
  "fetch(base+'/data',{credentials:'omit',cache:'no-store',headers:headers()})",
  "  .then(function(r){if(r.status===429||r.status===503){var busy=new Error('busy');busy.busy=true;throw busy;}if(!r.ok)throw new Error('gone');return r.json();})",
  "  .then(function(j){shared=j;boards=j.boards||[];document.title=(j.title||'Shared design')+' · Codoptic';$('#title').textContent=j.title||'Shared design';",
  "    if(!boards.length){$('#stage').textContent='';say('There is nothing to show here.');return;}",
  "    show(0);return loadComments();})",
  "  .catch(function(e){if(e&&e.busy){$('#title').textContent='Shared design';say('Many people are opening this link right now. Wait a moment, then reload.',true);return;}$('#title').textContent='This link is not here';say('This link may have ended. Ask the person who sent it for a new one.',true);});",
  "})();",
].join('\n');

/** The page's markup. The title and every board are filled in by the script, so nothing from the design is in the HTML. */
export function pageHtml(): string {
  return [
    '<!DOCTYPE html>',
    '<html lang="en-AU">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    '<title>Shared design · Codoptic</title>',
    `<style>${PAGE_STYLE}</style>`,
    '</head>',
    '<body>',
    '<header>',
    '<h1 id="title">Shared design</h1>',
    '<p class="note">Anyone with this link can see these boards and comment. It works while the owner’s computer is on.</p>',
    '</header>',
    '<main>',
    '<div id="stage"><div id="box"><iframe id="frame" sandbox="allow-scripts" title="Board" referrerpolicy="no-referrer"></iframe></div></div>',
    '<nav aria-label="Boards">',
    '<button id="prev" type="button" aria-label="Previous board" title="Previous board (←)">‹</button>',
    '<span id="pos" aria-live="polite"></span>',
    '<button id="next" type="button" aria-label="Next board" title="Next board (→)">›</button>',
    '<button id="full" type="button" style="white-space:nowrap" aria-label="Full screen">Full screen</button>',
    '</nav>',
    '<p id="msg" role="status"></p>',
    '<section id="comments" aria-labelledby="comments-h">',
    '<h2 id="comments-h">Comments</h2>',
    '<div id="form">',
    '<label>Name <input id="name" maxlength="60" autocomplete="off" placeholder="Your name"></label>',
    '<label>Comment <textarea id="text" maxlength="2000" placeholder="Write a comment on this board"></textarea></label>',
    '<button id="send" type="button">Post comment</button>',
    '</div>',
    '<ul id="list" aria-live="polite"></ul>',
    '</section>',
    '</main>',
    `<script>${PAGE_SCRIPT}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

/**
 * The page's Content-Security-Policy. Scripts by hash only (the page's and the board frame's); styles from the page and the
 * sanitised boards; pictures and fonts inline; no connection but to its own address; no framing of it by anyone.
 */
export function pageCsp(): string {
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src ${hash(PAGE_SCRIPT)} ${hash(BRIDGE_SOURCE)} ${hash(FORWARD_SOURCE)}`,
    "style-src 'self' 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    "media-src data: blob:",
    "connect-src 'self'",
    "frame-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}
