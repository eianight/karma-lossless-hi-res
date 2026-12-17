// Karma v2.0.0 — independent implementation of the BitChord HTTP addon protocol.
// Architecture inspired by Unknown2077/bitchord-flac-addon (no upstream code copied).
// Sources: Internet Archive and Wikimedia Commons. Only public-domain / CC BY / CC BY-SA recordings.
// Official API guide: https://bitchord.kushagrasingh.in/docs
const VERSION = "2.0.0";
const IA = "https://archive.org";
const WC = "https://commons.wikimedia.org";
const MANIFEST = {
id: "dev.karma.lossless",
name: "Karma",
version: VERSION,
description: "Native FLAC | CD quality and Hi-Res | Open recordings",
resources: ["search", "stream"],
allowDownloads: 1,
checkValidLossless: 0,
settings: [{
key: "quality", type: "select", label: "Audio quality", default: "auto",
options: [
{value: "auto", label: "Auto (any verified FLAC)"},
{value: "lossless", label: "CD quality (16-bit / 44.1 kHz)"},
{value: "hires", label: "Hi-Res (24-bit / above 44.1 kHz)"},
{value: "strict", label: "Strict FLAC (any native FLAC)"}
]
}]
};
const UA = "KarmaLossless/2.0 (https://karma-lossless.eian96174.workers.dev)";
const headers = {"User-Agent": UA, "Api-User-Agent": UA};
const clean = x => String(Array.isArray(x) ? x.join(", ") : x ?? "").trim();
const strip = x => clean(x).replace(/<[^>]>/g, " ").replace(/ | /g, " ").replace(/&/g, "&").replace(/\s+/g, " ").trim();
const words = x => clean(x).toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) || [];
const duration = x => {
const s = clean(x);
if (/^\d+(.\d+)?$/.test(s)) return Number(s);
if (/^\d+(?::\d+){1,2}(?:.\d+)?$/.test(s)) return s.split(":").reduce((a,b)=>a60+Number(b),0);
return undefined;
};
function json(value, status = 200) {
return new Response(JSON.stringify(value), {
status, headers: {"Content-Type":"application/json; charset=utf-8","Access-Control-Allow-Origin":"","Cache-Control":"no-store"}
});
}
function licenseURL(x) {
  for (const s of (Array.isArray(x) ? x : [x])) {
    try {
      const u = new URL(String(s).trim());

      if (!["http:", "https:"].includes(u.protocol)) continue;
      if (u.hostname !== "creativecommons.org") continue;

      const p = u.pathname.split("/").filter(Boolean);

      if (p[0] === "licenses" &&
          ["by", "by-sa"].includes(p[1]) &&
          p[2]) {
        return u.href;
      }

      if (p[0] === "publicdomain" &&
          ["zero", "mark"].includes(p[1]) &&
          p[2] === "1.0") {
        return u.href;
      }
    } catch {
      continue;
    }
  }

  return null;
}
async function getJSON(url, timeout = 4500) {
const r = await fetch(url, {headers, signal: AbortSignal.timeout(timeout)});
if (!r.ok) throw new Error("HTTP " + r.status);
return r.json();
}
function iaURL(id, filename) {
return IA + "/download/" + encodeURIComponent(id) + "/" + filename.split("/").map(encodeURIComponent).join("/");
}
function validIA(id, file) {
return /^[\w.-]{1,200}$/.test(id) && id !== "." && id !== ".." &&
typeof file === "string" && file.length <= 850 && /.flac$/i.test(file) &&
file.split("/").every(s=>s && s !== "." && s !== ".." && !/[\\x00-\x1f]/.test(s));
}
function publicFLAC(f) {
return /.flac$/i.test(f.name || "") && ![true, 1, "true", "1","yes"].includes(f.private);
}
function archiveTracks(id, d) {
const m = d.metadata || {}, license = licenseURL(m.licenseurl);
if (!license || [true,1,"true","1","yes"].includes(m.access_restricted_item)) return [];
return (d.files || []).filter(f=>publicFLAC(f) && validIA(id, f.name)).slice(0,35).map(f=>({
id: "ia:" + id + ":" + f.name,
title: clean(f.title) || f.name.split("/").pop().replace(/.flac$/i,""),
artist: clean(f.creator || m.creator) || "Unknown artist",
album: clean(m.title) || "Internet Archive",
duration: duration(f.length),
artworkURL: IA + "/services/img/" + encodeURIComponent(id),
format: "flac",
source: "Internet Archive",
license, attributionURL: IA + "/details/" + encodeURIComponent(id),
size: Number(f.size) || undefined
}));
}
async function searchArchive(q) {
const t = words(q).slice(0,8).map(x=>'"'+x+'"').join(" AND ");
if (!t) return [];
const p = new URLSearchParams({q:"mediatype:audio AND format:FLAC AND licenseurl: AND ("+t+")", rows:"18",output:"json"});
p.append("fl[]","identifier"); p.append("fl[]","licenseurl");
let result = await getJSON(IA + "/advancedsearch.php?" + p);
if (!Array.isArray(result.response?.docs)) throw new Error("Unexpected Archive search response");
const eligible = docs => docs.filter(d => !d.licenseurl || licenseURL(d.licenseurl));
// Some Archive items have license information only in item metadata.
// A broader query is safe because archiveTracks still requires an explicit license.
if (!eligible(result.response.docs).length) {
p.set("q","mediatype:audio AND format:FLAC AND ("+t+")");
result = await getJSON(IA + "/advancedsearch.php?" + p);
if (!Array.isArray(result.response?.docs)) throw new Error("Unexpected Archive search response");
}
const ids = [...new Set(eligible(result.response.docs).map(d=>d.identifier).filter(id=>typeof id==="string" && /^[\w.-]+$/.test(id)))].slice(0,8);
const tracks = [], errors = [];
// Four connections at a time, leaving space for the second source.
for (let i=0;i<ids.length;i+=4) {
await Promise.all(ids.slice(i,i+4).map(async id=>{
try { tracks.push(...archiveTracks(id,await getJSON(IA+"/metadata/"+encodeURIComponent(id), 3200))); }
catch(e) { errors.push(String(e.message)); }
}));
if (tracks.length >= 24) break;
}
if (!tracks.length && errors.length) throw new Error("Archive metadata: "+errors[0]);
return tracks;
}
function commonsTrack(page) {
const info = page.imageinfo?.[0], m = info?.extmetadata || {};
const file = clean(page.title);
const license = licenseURL(m.LicenseUrl?.value);
// Require an explicit accepted license and the original native FLAC URL.
if (!license || !/^File:.+.flac$/i.test(file) || !info?.url) return null;
let u; try { u=new URL(info.url); } catch { return null; }
if (u.protocol!=="https:" || u.hostname!=="upload.wikimedia.org" || !/.flac$/i.test(u.pathname)) return null;
const meta = Array.isArray(info.metadata) ? info.metadata : [];
const d = meta.find(x=>["length","duration","playtime_seconds"].includes(clean(x.name).toLowerCase()));
return {
id: "wc:"+file,
title: file.slice(5).replace(/.flac$/i,"").replace(//g," "),
artist: strip(m.Artist?.value).slice(0,240) || "Unknown artist",
album: "Wikimedia Commons",
duration: duration(d?.value),
format:"flac", source:"Wikimedia Commons",
license, attributionURL: WC+"/wiki/"+encodeURIComponent(file.replace(/ /g,"")),
url:u.href, size:Number(info.size) || undefined
};
}
function commonsQuery(extra) {
const p = new URLSearchParams({action:"query",format:"json",formatversion:"2",prop:"imageinfo",iiprop:"url|size|mime|metadata|extmetadata",iiextmetadatafilter:"LicenseUrl|Artist",...extra});
return getJSON(WC+"/w/api.php?"+p, 5000);
}
async function searchCommons(q) {
const safe = words(q).slice(0,8).join(" ");
if (!safe) return [];
const d = await commonsQuery({generator:"search",gsrnamespace:"6",gsrsearch:safe+" filemime:audio/x-flac",gsrlimit:"12"});
if (d.error) throw new Error("Commons: " + clean(d.error.code));
return (d.query?.pages || []).map(commonsTrack).filter(Boolean);
}
function rank(track, q) {
const title = words(track.title), artist = words(track.artist), album=words(track.album);
const t=words(q);
return t.reduce((score,x)=>score+(title.includes(x)?5:artist.includes(x)?4:album.includes(x)?2:0),0);
}
function searchRow(t) {
// Don't assert sample rate or bit depth until we inspect the actual audio.
const {url,size,...row}=t;
return row;
}
async function searchAll(q) {
const started = Date.now();
const work = [["archive",searchArchive],["commons",searchCommons]];
const settled = await Promise.all(work.map(async ([source,fn])=>{
const start=Date.now();
try {
const tracks=await fn(q);
return {source,tracks,ms:Date.now()-start,ok:true};
} catch(e) {
return {source,tracks:[],ms:Date.now()-start,ok:false,error:clean(e.message).slice(0,120)};
}
}));
const seen = new Set();
const tracks=settled.flatMap(x=>x.tracks).filter(t=>{
if (!t.title || seen.has(t.id)) return false;
seen.add(t.id); return true;
}).sort((a,b)=>rank(b,q)-rank(a,q)).slice(0,28).map(searchRow);
return {tracks, sources:settled.map(({tracks,...s})=>({...s,count:tracks.length})),elapsedMs:Date.now()-started};
}
function qualityMode(raw) {
const s=clean(raw).toLowerCase();
// Host native LOSSLESS is treated as best FLAC; custom CD picker uses "lossless" lowercase.
if (raw==="lossless" || s==="cd") return "cd";
if (s==="hires" || s==="hi_res_lossless") return "hires";
return "auto";
}
function parseFLAC(b) {
if (b.length<42 || String.fromCharCode(...b.subarray(0,4))!=="fLaC" ||
(b[4]&127)!==0 || b[5]!==0 || b[6]!==0 || b[7]!==34) throw new Error("Native FLAC STREAMINFO not found");
const sampleRate=(b[18]<<12)|(b[19]<<4)|(b[20]>>4);
const channels=((b[20]>>1)&7)+1;
const bitDepth=(((b[20]&1)<<4)|(b[21]>>4))+1;
const samples=(b[21]&15)*4294967296 + b[22]*16777216 + b[23]65536 + b[24]256 + b[25];
if (!sampleRate || bitDepth<4 || bitDepth>32) throw new Error("Invalid FLAC metadata");
return {sampleRate,channels,bitDepth,duration:samples ? samples/sampleRate : undefined};
}
async function inspectFLAC(url) {
const r=await fetch(url,{headers:{...headers,Range:"bytes=0-41"},signal:AbortSignal.timeout(7000)});
if (!r.ok || !r.body) throw new Error("Audio source HTTP "+r.status);
const reader=r.body.getReader(), b=new Uint8Array(42);
let offset=0;
try {
while(offset<42) {
const {done,value}=await reader.read();
if(done)break;
const chunk=value.subarray(0,42-offset); b.set(chunk,offset); offset+=chunk.length;
}
} finally { await reader.cancel().catch(()=>{}); }
if(offset<42) throw new Error("Incomplete FLAC header");
return parseFLAC(b);
}
async function resolveTrack(id) {
if(id.startsWith("ia:")) {
const m=/^ia:([^:]+):(.+)$/.exec(id);
if(!m || !validIA(m[1],m[2])) return null;
const d=await getJSON(IA+"/metadata/"+encodeURIComponent(m[1]));
const t=archiveTracks(m[1],d).find(x=>x.id===id);
// Search only returns a limited number of files, but old saved IDs should still resolve.
if(t) return {...t,url:iaURL(m[1],m[2])};
const meta=d.metadata || {}, license=licenseURL(meta.licenseurl);
if(!license || [true,1,"true","1","yes"].includes(meta.access_restricted_item))return null;
const f=(d.files||[]).find(x=>x.name===m[2] && publicFLAC(x));
return f ? {url:iaURL(m[1],m[2]),size:Number(f.size)||undefined,source:"Internet Archive",license,attributionURL:IA+"/details/"+encodeURIComponent(m[1])} : null;
}
if(id.startsWith("wc:File:") && id.length<=850 && /.flac$/i.test(id)) {
const name=id.slice(3);
if(name.includes("|"))return null;
const d=await commonsQuery({titles:name});
if(d.error) throw new Error("Commons lookup failed");
return (d.query?.pages||[]).map(commonsTrack).find(x=>x) || null;
}
return null;
}
async function stream(id,rawQuality) {
const t=await resolveTrack(id);
if(!t) return json({error:"Track not found or license unavailable"},404);
const info=await inspectFLAC(t.url);
const hiRes=info.bitDepth>=24 && info.sampleRate>44100;
const cd=info.bitDepth===16 && info.sampleRate===44100;
const mode=qualityMode(rawQuality);
if((mode==="cd"&&!cd)||(mode==="hires"&&!hiRes)) {
return json({error:"Requested FLAC quality unavailable for this recording",available:info},404);
}
const bitrate=t.size && info.duration ? Math.round(t.size8/info.duration) : undefined;
const label=hiRes?"Hi-Res Lossless":"Lossless";
return json({
url:t.url,format:"flac",codec:"flac",container:"flac",manifest:"none",encrypted:false,
mimeType:"audio/flac",audioQuality:hiRes?"HI_RES_LOSSLESS":"LOSSLESS",
quality:label+" · "+info.bitDepth+"-bit / "+(info.sampleRate/1000)+" kHz",
...info,bitrate,source:t.source,license:t.license,attributionURL:t.attributionURL
});
}
function requestedQuery(p) {
return clean(p.get("q")||p.get("query")||p.get("search")||p.get("term")||
[p.get("title"),p.get("artist")].filter(Boolean).join(" ")).slice(0,150);
}
async function cachedSearch(request,q) {
const cache=globalThis.caches?.default;
const key=new URL(request.url);
key.pathname="/_karma_cache_v2";
key.search=new URLSearchParams({q:q.toLowerCase()}).toString();
if(cache) {
try { const hit=await cache.match(key.href); if(hit) return json(await hit.json()); } catch {}
}
const result=await searchAll(q);
const response={tracks:result.tracks};
console.log(JSON.stringify({route:"search",count:result.tracks.length,sources:result.sources}));
if(cache && result.tracks.length) {
try {
await cache.put(key.href,new Response(JSON.stringify(response),{
headers:{"Content-Type":"application/json","Cache-Control":"public, max-age=180"}
}));
}catch{}
}
if(!result.tracks.length && result.sources.every(s=>!s.ok)) return json({...response,error:"Both sources unavailable. See /diagnostics."},502);
return json(response);
}
export default {
async fetch(request) {
const u=new URL(request.url);
try {
if(request.method==="OPTIONS")return new Response(null,{status:204,headers:{"Access-Control-Allow-Origin":"","Access-Control-Allow-Methods":"GET, OPTIONS"}});
if(request.method!=="GET")return json({error:"Method not allowed"},405);
if(u.pathname==="/")return json({name:"Karma",version:VERSION,status:"online",sources:["Internet Archive","Wikimedia Commons"],format:"FLAC"});
if(u.pathname==="/manifest.json")return json(MANIFEST);
if(u.pathname==="/search"||u.pathname==="/diagnostics") {
const q=requestedQuery(u.searchParams);
if(!q)return json({tracks:[]});
if(u.pathname==="/diagnostics")return json(await searchAll(q));
return await cachedSearch(request,q);
}
if(u.pathname.startsWith("/stream/"))return await stream(decodeURIComponent(u.pathname.slice(8)),u.searchParams.get("quality"));
return json({error:"Not found"},404);
}catch(e) {
console.log(JSON.stringify({route:"request",error:clean(e.message).slice(0,120)}));
return json({error:clean(e.message)||"Source unavailable"},502);
}
}
};
