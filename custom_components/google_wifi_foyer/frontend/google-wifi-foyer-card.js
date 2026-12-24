// Google Wifi Foyer 0.7.0 • kort v4.1 • Lovelace • Ingen eksterne avhengigheter
// Kilde for entitets-ID-er: custom_components/google_wifi_foyer/{device_tracker,switch,sensor}.py
const platform = 'google_wifi_foyer';
const text = x => typeof x === 'string' ? x.trim() : '';
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[c]));
const localized = value => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString('nb-NO', {day:'2-digit', month:'2-digit', year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—';
const collator = new Intl.Collator('nb', {numeric:true, sensitivity:'base'});
const only = xs => xs.length === 1 ? xs[0] : undefined;
const bool = x => typeof x === 'boolean' ? x : null;
const stateBool = s => s === 'on' ? true : s === 'off' ? false : null;
const yes = b => b === true ? 'Ja' : b === false ? 'Nei' : 'Ukjent';
const validMac = mac => /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(mac) &&
  !/^00:00:00:00:00:00$/.test(mac) && !(parseInt(mac.slice(0,2),16) & 1);
const idsFor = h => Object.keys(h.entities || {}).filter(id =>
  h.entities[id]?.platform === platform && /^(device_tracker|sensor|switch)\./.test(id)).sort();

async function registry(h, ids) {
  const result = {};
  for (let i=0; i<ids.length; i+=100) {
    const chunk = ids.slice(i,i+100);
    const entries = await h.callWS({type:'config/entity_registry/get_entries',entity_ids:chunk});
    for (const id of chunk) {
      const e = entries[id];
      if (e?.platform === platform && e.entity_id === id && !e.disabled_by &&
          e.config_entry_id && text(e.unique_id)) result[id] = e;
    }
  }
  return result;
}

// ScannerEntity.unique_id i HA Core returnerer MAC, også når integrasjonen setter
// _attr_unique_id. Eldre/andre sporere kan ha Foyers <group>_<station> i stedet.
const macKey = x => {
  const v=text(x).toUpperCase();
  return /^(?:[A-F0-9]{2}[:-]){5}[A-F0-9]{2}$|^[A-F0-9]{12}$/.test(v)
    ? v.replace(/[:-]/g,'') : '';
};

function networkEvidence(list,st) {
  const networks=new Map();
  for(const e of list){
    const key=e.config_entry_id;
    if(!networks.has(key)) networks.set(key,{groups:new Set(),macs:new Map(),stations:new Map()});
    const net=networks.get(key), u=e.unique_id;
    const suffix=e.entity_id.startsWith('switch.')?'_guest_network':'_access_points';
    if ((e.entity_id.startsWith('switch.') || e.entity_id.startsWith('sensor.')) &&
        u.endsWith(suffix) && u.length>suffix.length) net.groups.add(u.slice(0,-suffix.length));
    const s=st[e.entity_id], a=s?.attributes;
    if(!e.entity_id.startsWith('sensor.') || !a?.access_point_id || !Array.isArray(a.clients) ||
       !u.endsWith('_'+a.access_point_id+'_connected_clients') ||
       ['unavailable','unknown'].includes(s.state) || a.restored)continue;
    for(const client of a.clients){
      const k=macKey(client?.mac_address), station=text(client?.station_id);
      if(!k || !station) continue;
      for(const [map,from,to] of [[net.macs,k,station],[net.stations,station,k]]){
        if(!map.has(from))map.set(from,new Set());
        map.get(from).add(to);
      }
    }
  }
  return networks;
}

// Samme integrasjon, fysisk enhet og config entry er alltid påkrevd.
// Kryssjekk stasjons-ID mot aksesspunktets klientliste når den finnes.
function stationMatch(t,sw,mac,net) {
  if(!t || !sw || !net || !t.device_id || t.device_id!==sw.device_id ||
     t.platform!==platform || sw.platform!==platform || t.config_entry_id!==sw.config_entry_id ||
     !sw.entity_id.startsWith('switch.') || !validMac(mac) || net.groups.size>1)return false;
  const u=sw.unique_id, marker='_station_', end='_paused', key=macKey(mac);
  if(!u.endsWith(end))return false;
  const matches=[];
  for(let i=u.indexOf(marker);i>0;i=u.indexOf(marker,i+1)){
    const group=u.slice(0,i), station=u.slice(i+marker.length,-end.length);
    if(!station || (net.groups.size&&!net.groups.has(group)))continue;
    if(t.unique_id!==group+'_'+station && macKey(t.unique_id)!==key)continue;
    const fromMac=net.macs.get(key), fromStation=net.stations.get(station);
    if((fromMac && (fromMac.size!==1 || !fromMac.has(station))) ||
       (fromStation && (fromStation.size!==1 || !fromStation.has(key))))continue;
    matches.push(station);
  }
  return matches.length===1;
}

function models(h, reg, cfg) {
  const st = h.states, list = Object.values(reg);
  const networks=networkEvidence(list,st);
  const switches = list.filter(e => e.entity_id.startsWith('switch.'));
  const families = list.filter(e => e.entity_id.startsWith('sensor.') &&
    e.unique_id.endsWith('_connected_clients') && Array.isArray(st[e.entity_id]?.attributes.members));
  const trackers = Object.values(st).filter(s => s.entity_id.startsWith('device_tracker.') &&
    (text(s.attributes.google_wifi_name) || reg[s.entity_id]) &&
    (!cfg.config_entry_id || reg[s.entity_id]?.config_entry_id === cfg.config_entry_id));
  return trackers.map(s => {
    const id=s.entity_id, a=s.attributes, t=reg[id], live=['home','not_home'].includes(s.state);
    const name=text(a.friendly_name)||text(a.google_wifi_name)||id;
    const mac=text(a.mac).toUpperCase(), ip=text(a.ip), ap=text(a.access_point_name), room=text(a.access_point_room);
    const online=s.state==='home' ? true : s.state==='not_home' ? false : null;
    const total=live ? bool(a.internet_paused) : null;
    const hasGroups=Array.isArray(a.family_groups);
    const groups=hasGroups ? a.family_groups.map(text).filter(Boolean) : [];
    const sameDevice=switches.filter(w=>t?.device_id && w.device_id===t.device_id && w.config_entry_id===t.config_entry_id);
    const candidates=sameDevice.filter(w=>stationMatch(t,w,mac,networks.get(t.config_entry_id)));
    const sw=only(candidates), ss=st[sw?.entity_id], sa=ss?.attributes||{};
    const confirmed=sw && ss && !('family_group_id' in sa) && !('ssid' in sa) &&
      !('schedules' in sa) && !sa.restored && !!text(a.google_wifi_name) && validMac(mac);
    const individual=confirmed ? stateBool(ss.state) : null;

    // Kryssjekk Family Wi-Fi med gruppesensorens medlemsliste og gruppens egen bryter.
    // Gruppemedlemskap alene sier ingenting om pause.
    const policies=[];
    for (const m of families) {
      if (!t || m.config_entry_id!==t.config_entry_id) continue;
      const ms=st[m.entity_id], ma=ms.attributes;
      if (!ma.family_group_id || ['unknown','unavailable'].includes(ms.state) || ma.restored) continue;
      // members[].entity_id kan mangle når sporeren er registrert med MAC.
      // Bruk da bare entydige, opprinnelige gruppenavn fra samme nettverk for visning.
      const byMember=ma.members.some(v=>v?.entity_id===id);
      const byGroup=ma.members.some(v=>v && !v.entity_id) && groups.some(g=>
        g+' connected clients'===m.original_name &&
        families.filter(f=>f.config_entry_id===t.config_entry_id && f.original_name===m.original_name).length===1);
      if(!byMember && !byGroup)continue;
      const key=m.unique_id.slice(0,-'_connected_clients'.length)+'_paused';
      const w=only(switches.filter(v=>v.config_entry_id===t.config_entry_id && v.unique_id===key &&
        st[v.entity_id]?.attributes.family_group_id===ma.family_group_id));
      policies.push(stateBool(st[w?.entity_id]?.state));
    }
    let family = null;
    if (live && policies.includes(true)) family=true;
    else if (live && groups.length && policies.length===groups.length && policies.every(p=>p===false)) family=false;
    // Samlet pause er et logisk ELLER av de to kildene.
    if (total===false && family===null) family=false;
    if (total===true && individual===false && family===null) family=true;
    if (live && Array.isArray(a.family_groups) && !a.family_groups.length && !policies.length &&
        family===null && individual===true) family=false;
    const conflict=(total===false && (individual===true || family===true)) ||
      (total===true && individual===false && family===false);
    let reason='';
    if (!cfg.controls) reason='Dette panelet er skrivebeskyttet.';
    else if (cfg.protected_trackers.includes(id)) reason='Klienten er beskyttet i oppsettet.';
    else if (!h.connected) reason='Ingen forbindelse til Home Assistant.';
    else if (!live || a.restored || total===null) reason='Klientstatus er ukjent. Vent på nye data.';
    else if (!t || !t.device_id || !validMac(mac)) reason='Kan ikke bekrefte både MAC-adresse og enhet i registeret.';
    else if (!candidates.length && sameDevice.length) reason='Fant en bryter på samme enhet, men kunne ikke bekrefte klient-ID eller nettverk. Styring er sperret.';
    else if (!candidates.length) reason='Fant ingen aktiv Foyer-bryter på samme enhet og nettverk. Sjekk «Internet paused» og last inn siden på nytt.';
    else if (!confirmed || individual===null) reason='Bryteren er utilgjengelig eller koblingen er tvetydig.';
    else if (conflict) reason='Statusene stemmer ikke overens. Vent på neste oppdatering.';
    else if (individual===false && total) reason='Family Wi-Fi pauser denne klienten. Kontroller gruppen under Family Wi-Fi eller i Google Home.';
    else if (individual===false && !online) reason='En frakoblet klient kan ikke settes på pause her.';
    const action=reason ? '' : individual ? 'turn_off' : 'turn_on';
    const band=a.connection_type==='Wired' ? 'Kabel' : text(a.wireless_band) || (a.connection_type==='Wireless' ? 'Wi-Fi' : '');
    const last=localized(a.last_seen);
    const r={name,id,mac,ip,ap,room,online,total,groups,hasGroups,individual,family,conflict,reason,action,band,last,
      lastTime:Date.parse(a.last_seen)||0,sw:sw?.entity_id,google:text(a.google_wifi_name),expires:total && Date.parse(a.pause_expires_at)>0 ? localized(a.pause_expires_at) : '—',
      type:text(a.friendly_type),entry:t?.config_entry_id,guest:a.guest_network===true};
    r.fingerprint=JSON.stringify([id,t?.id,t?.config_entry_id,t?.unique_id,t?.device_id,mac,name,ip,r.google,
      sw?.entity_id,sw?.id,sw?.unique_id,online,total,individual,family,action,groups,s.last_changed,ss?.last_changed]);
    r.search=[name,id,r.google,ip,mac,mac.replaceAll(':',''),ap,room,band,last,...groups,r.sw,r.type,a.manufacturer,
      r.guest?'gjest':'',total?'pause':'',individual?'individuell':'',family?'family wi-fi':''].join(' ').toLowerCase();
    return r;
  });
}
const paths={
  wifi:'M2 8Q12 0 22 8 M5.5 12Q12 6.5 18.5 12 M9 16Q12 13.5 15 16 M12 20h.01',
  all:'M3 4h12v10H3z M6 18h6 M9 14v4 M17 9h5v11h-5z',
  pause:'M9 8v8 M15 8v8 M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
  off:'M2 3l20 18 M2 8l2-1 M8 5Q15 2 22 8 M5.5 12Q7 10.7 8 10.5 M13 9.5Q16 10 18.5 12 M9 16Q12 13.5 15 16 M12 20h.01',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  right:'M9 6l6 6-6 6', close:'M6 6l12 12 M18 6L6 18',
  lock:'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4 M12 15v2',
  phone:'M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1 M11 18.5h2',
  tv:'M2 5h20v13H2z M8 21h8',
  laptop:'M4 5h16v12H4z M2 19h20',
  speaker:'M6 3h12v18H6z M15 14a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M12 7h.01',
  box:'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10',
  game:'M7 6h10q3 0 4 6l1 5q-1 5-6-1H8q-5 6-6 1l1-5q1-6 4-6 M6 11h4 M8 9v4 M15 12h.01 M18 10h.01',
  check:'M5 12l5 5L20 7',info:'M12 11v5 M12 7h.01 M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
};
const icon=(name,size=20)=>`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
function glyph(r) {
  const n=(r.type+' '+r.name).toLowerCase();
  return /iphone|telefon|phone|mobil|pixel|ipad|tablet|galaxy/.test(n)?'phone':
    /tv|chromecast|television/.test(n)?'tv':/laptop|book|pc|thinkpad|computer/.test(n)?'laptop':
    /sonos|speaker|audio|høyttaler/.test(n)?'speaker':/playstation|xbox|console|nintendo/.test(n)?'game':'box';
}
const connection=r=>r.online===true?'Tilkoblet':r.online===false?'Frakoblet':'Ukjent';
const filters=[
  ['all','Alle klienter',r=>true], ['wifi','Tilkoblet',r=>r.online===true],
  ['off','Frakoblet',r=>r.online===false], ['pause','På pause',r=>r.total===true]
];
const sorts={connection:'Tilkobling',name:'Klient',ap:'Aksesspunkt',ip:'IP-adresse',last:'Sist sett',paused:'Samlet pause',individual:'Individuell',family:'Family Wi-Fi'};
const by=(key,r)=>({connection:r.online===true?0:r.online===false?1:2,name:r.name,ap:r.ap||'￿',ip:r.ip||'￿',
  last:-r.lastTime,paused:+!r.total,individual:+!r.individual,family:+!r.family})[key];
const sortOptions=Object.entries(sorts).map(([k,v])=>`<option value="${k}">Sorter etter ${v.toLowerCase()}</option>`).join('');
const line=(k,v)=>`<dt>${esc(k)}</dt><dd>${esc(v||'—')}</dd>`;
const policy=b=>b===true?'<b class="amber">På pause</b>':b===false?'Ingen pause':'Ukjent';
function row(r,pending) {
  const summary=r.total===null?'Ukjent':r.total?'På pause':'Ingen pause';
  const fam=r.groups.join(', ');
  const status=r.conflict?'Sjekk status':summary;
  const loc=[r.room!==r.ap?r.room:'',r.band].filter(Boolean).join(' · ');
  return `<tr>
    <td class="client"><div class="flex"><span class="device">${icon(glyph(r))}</span><div><strong>${esc(r.name)}</strong><small>${esc(r.ip||'—')}${r.guest?' · Gjest':''}</small></div></div></td>
    <td class="connect"><span class="dot ${r.online===true?'green':''}"></span>${connection(r)}<small>${r.online===true?esc(r.mac||'—'):esc(r.last)}</small></td>
    <td data-label="Aksesspunkt">${esc(r.ap||'—')}<small>${esc(loc)}</small></td>
    <td data-label="Samlet pause"><span class="badge ${r.total===null?'':r.total||r.conflict?'warn':'ok'}">${icon(r.conflict||r.total===null?'info':r.total?'pause':'check',15)}${status}</span></td>
    <td data-label="Individuell">${r.individual===null?'<span class="sub">—</span>':policy(r.individual)}</td>
    <td data-label="Family Wi-Fi">${r.family===false&&!fam&&r.hasGroups?'<span class="sub">Ingen gruppe</span>':policy(r.family)}<small>${esc(fam)}</small></td>
    <td class="end"><button class="detail ${r.action?'primary':''}" data-id="${esc(r.id)}" aria-label="${esc(r.name)} – detaljer og styring" ${pending?'disabled':''}>${pending?'Venter…':r.action?'Styr':'Detaljer'} ${icon('right',15)}</button></td>
  </tr>`;
}
// Én handling per gruppe. Koble alltid med Foyers interne gruppe-ID, aldri med visningsnavn.
function familyModels(h,reg,cfg) {
  const st=h.states,list=Object.values(reg),nets=networkEvidence(list,st);
  const sensors=list.filter(e=>e.platform===platform && e.entity_id.startsWith('sensor.') &&
    e.unique_id.includes('_family_') && e.unique_id.endsWith('_connected_clients') &&
    (!cfg.config_entry_id || cfg.config_entry_id===e.config_entry_id));
  const switches=list.filter(e=>e.platform===platform && e.entity_id.startsWith('switch.'));
  const groups=sensors.map(m=>{
    const id=m.entity_id, ms=st[id], a=ms?.attributes||{}, entry=m.config_entry_id;
    const familyId=text(a.family_group_id), stem=m.unique_id.slice(0,-'_connected_clients'.length);
    const end='_family_'+familyId, group=stem.endsWith(end)?stem.slice(0,-end.length):'';
    const expected=stem+'_paused', net=nets.get(entry);
    const candidates=switches.filter(w=>w.config_entry_id===entry &&
      (w.unique_id===expected || (familyId && st[w.entity_id]?.attributes.family_group_id===familyId)));
    const w=only(candidates), ss=st[w?.entity_id], sa=ss?.attributes||{};
    const verified=!!(familyId && group && m.device_id && entry && w && w.device_id===m.device_id &&
      w.unique_id===expected && sa.family_group_id===familyId && !('ssid' in sa) && !sa.restored &&
      (!net.groups.size || (net.groups.size===1 && net.groups.has(group))) &&
      sensors.filter(e=>e.config_entry_id===entry && (e.unique_id===m.unique_id ||
        st[e.entity_id]?.attributes.family_group_id===familyId)).length===1);
    const paused=verified?stateBool(ss?.state):null;
    const strip=(v,suffix)=>text(v).endsWith(suffix)?text(v).slice(0,-suffix.length).trim():'';
    const sensorName=strip(m.original_name,' connected clients');
    const switchName=strip(w?.original_name,' internet paused');
    const name=sensorName||switchName||strip(a.friendly_name,' connected clients')||text(a.friendly_name)||id;
    const members=(Array.isArray(a.members)?a.members:[]).map(v=>({
      id:text(v?.entity_id),name:text(v?.name)||text(v?.entity_id)||'Ukjent klient',online:bool(v?.connected)
    })).sort((x,y)=>collator.compare(x.name,y.name)||collator.compare(x.id,y.id));
    const count=members.length, online=members.filter(x=>x.online).length;
    let reason='';
    if(!cfg.controls || !cfg.family_controls)reason='Gruppestyring er slått av i kortet.';
    else if(!h.connected)reason='Ingen forbindelse til Home Assistant.';
    else if(!verified)reason='Kan ikke bekrefte én gruppebryter og tilhørende sensor på samme nettverk.';
    else if(paused===null || !ms || a.restored || ['unknown','unavailable'].includes(ms.state))reason='Gruppestatus er utilgjengelig.';
    else if(sensorName && switchName && sensorName!==switchName)reason='Gruppenavnene stemmer ikke overens. Last inn siden på nytt.';
    else if(!Array.isArray(a.members) || a.member_count!==count || members.some(v=>v.online===null) ||
        Number(ms.state)!==online)reason='Medlemslisten er ufullstendig. Vent på oppdatering.';
    else if(!paused && count===0)reason='Gruppen har ingen medlemmer.';
    if(!reason) for(const tid of cfg.protected_trackers){
      const t=reg[tid], ts=st[tid];
      if(t&&t.config_entry_id!==entry)continue;
      if(members.some(v=>v.id===tid) || ts?.attributes.family_groups?.includes(name)){
        reason='Gruppen inneholder en beskyttet klient. Styring er sperret.';break;
      }
      if(!paused && members.some(v=>!v.id) && (!t || !ts || ts.attributes.restored ||
         !['home','not_home'].includes(ts.state) || !Array.isArray(ts.attributes.family_groups) ||
         !sensorName || !switchName)){
        reason='Kan ikke utelukke at en beskyttet klient er medlem. Gruppepause er sperret.';break;
      }
    }
    const action=reason?'':paused?'turn_off':'turn_on';
    const sw=verified?w.entity_id:null;
    const device=h.devices?.[m.device_id];
    const network=text(device?.name_by_user)||text(device?.name);
    const fingerprint=JSON.stringify(['family',entry,id,m.id,m.unique_id,m.device_id,sw,w?.id,w?.unique_id,
      familyId,name,network,paused,ss?.last_changed,action,reason,members]);
    return {id,sw,name,entry,network,paused,action,reason,members,count,online,fingerprint,isGroup:true};
  });
  return groups.sort((a,b)=>collator.compare(a.name,b.name)||collator.compare(a.id,b.id));
}
function familyPanel(groups,pending){
  if(!groups.length)return '';
  const tiles=groups.map(g=>{
    const waiting=pending.has(g.id);
    const subtitle=g.network || (groups.some(x=>x.id!==g.id && x.name===g.name)?g.sw||g.id:'');
    const label=waiting?'Venter…':!g.action?'Detaljer':g.paused?'Fjern pause':'Sett på pause';
    return `<div class="family-tile">
      <div class="group-name"><strong>${esc(g.name)}</strong><small>${esc(subtitle)}</small></div>
      <span class="badge ${g.paused===null?'':g.paused?'warn':'ok'}">${icon(g.paused===null?'info':g.paused?'pause':'check',15)}${g.paused===null?'Ukjent':g.paused?'På pause':'Ingen pause'}</span>
      <span class="member-count">${g.online} av ${g.count} tilkoblet</span>
      <button class="detail ${g.action?'primary':''}" data-family="${esc(g.id)}" aria-label="${esc(g.name)} – ${label}" ${waiting?'disabled':''}>${label} ${icon('right',15)}</button>
    </div>`;
  }).join('');
  return `<section class="family"><h2>Family Wi-Fi</h2><div class="group-grid">${tiles}</div></section>`;
}

// The editor only reads the registry and emits Lovelace configuration changes.
const CARD_TYPE='google-wifi-foyer-card';
const EDITOR_TYPE=CARD_TYPE+'-editor';
const initialConfig=()=>({title:'Google Wifi',config_entry_id:'',sort_by:'connection',
  page_size:25,controls:false,family_controls:false,protected_trackers:[]});

class FoyerEditor extends HTMLElement {
  constructor(){
    super();
    this.attachShadow({mode:'open'});
    this.$=s=>this.shadowRoot.querySelector(s);
    this._registry={};this._seq=0;this._clients=[];this._networks=new Map();
    this.shadowRoot.innerHTML=`<style>
    :host{display:block;color:var(--primary-text-color,#192d38);font:14px/1.45 var(--primary-font-family,Roboto,Arial,sans-serif);
      --base:var(--card-background-color,#fff);--line:var(--divider-color,#d9e1e5);--mute:var(--secondary-text-color,#526773);
      --accent:var(--primary-color,#00776c);--soft:color-mix(in srgb,var(--accent) 8%,var(--base));container-type:inline-size}
    *{box-sizing:border-box}section{padding:14px 0}section+section{border-top:1px solid var(--line)}
    section:first-child{padding-top:4px}h3{font-size:16px;line-height:1.5;margin:0 0 10px;font-weight:600}
    label,small{display:block}[hidden]{display:none!important}small,.note{font-size:13px;color:var(--mute)}.note{margin:7px 0}
    .fields{display:grid;grid-template-columns:3fr 2fr;gap:11px 12px}.wide{grid-column:1/-1}
    .fields label{font-weight:500;min-width:0}input,select,button{font:inherit;color:inherit}
    input:not([type=checkbox]),select{display:block;padding:0 12px;width:100%;height:44px;color:inherit;background:var(--base);border:1px solid var(--line);border-radius:9px;font-weight:400;margin-top:4px}
    input::placeholder{color:var(--mute)}input:focus-visible,select:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .setting,.heading,.client,.search,.info{display:flex;align-items:center;gap:10px}
    .heading,.setting{justify-content:space-between}.setting{padding:9px 0;cursor:pointer}.setting:first-of-type{padding-top:0}
    .setting span,.client span{flex:1;min-width:0;overflow-wrap:anywhere}
    .setting input{appearance:none;flex:0 0 42px;width:42px;height:24px;border:1px solid var(--mute);background:var(--base);border-radius:16px;position:relative;margin:0 2px;cursor:pointer}
    .setting input:before{content:'';position:absolute;top:3px;left:3px;border-radius:50%;width:16px;height:16px;background:var(--mute)}
    .setting input:checked{background:var(--accent);border-color:var(--accent)}
    .setting input:checked:before{left:21px;background:var(--text-primary-color,#fff)}
    .setting:has(input:disabled){opacity:.6;cursor:default}.setting input:disabled{cursor:default}
    .info{padding:10px 12px;background:var(--soft);border-radius:10px;color:var(--primary-text-color,#192d38);font-size:13px}
    svg{flex:none}.heading h3{margin:0}.count{font-weight:500;color:var(--accent)}
    .search{margin:12px 0 8px}.search label{display:flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer}
    .search input[type=search]{margin:0;min-width:0;flex:1}.client input,.search input[type=checkbox]{width:18px;height:18px;margin:0;accent-color:var(--accent);flex:none}
    .client{padding:9px 12px;cursor:pointer}.client:hover,.client:has(input:checked){background:var(--soft)}
    .client+.client{border-top:1px solid var(--line)}.client small{font-size:12px;overflow-wrap:anywhere}
    .client strong{font-weight:500}.clients{border:1px solid var(--line);border-radius:10px;max-height:235px;overflow:auto;overscroll-behavior:contain}
    .empty{padding:12px;color:var(--mute)}.empty button{cursor:pointer;border:none;background:none;color:var(--accent);padding:4px}
    @container(max-width:355px){.fields{grid-template-columns:1fr}.search{align-items:stretch;flex-direction:column}.search input[type=search]{flex:auto}}
    </style>
    <section><h3>Visning</h3>
      <div class="fields">
        <label class="wide">Korttittel<input id="title" type="text" placeholder="Google Wifi" autocomplete="off"></label>
        <label class="wide">Nettverk<select id="network"><option value="">Alle nettverk</option></select></label>
        <label>Sorter etter<select id="sorting">${Object.entries(sorts).map(([key,v])=>`<option value="${key}">${esc(v)}</option>`).join('')}</select></label>
        <label>Klienter per side<input id="size" type="number" min="1" max="200" step="1" required inputmode="numeric" aria-describedby="limit"></label>
      </div><small id="limit" hidden>Velg et heltall fra 1 til 200.</small>
    </section>
    <section><h3>Internettpauser</h3>
      <label class="setting"><span>Tillat styring<small>Slå av for å gjøre hele kortet skrivebeskyttet.</small></span><input id="controls" type="checkbox" role="switch"></label>
      <label class="setting"><span>Styr Family Wi-Fi-grupper<small>En gruppepause gjelder alle medlemmene.</small></span><input id="family" type="checkbox" role="switch"></label>
      <div class="info">${icon('lock',17)}<span id="access"></span></div>
    </section>
    <section><div class="heading"><h3>Beskyttede klienter</h3><span class="count" aria-live="polite"></span></div>
      <p class="note">Huk av for å sperre styring av klienten og grupper den tilhører i dette kortet.</p>
      <div class="search"><input id="find" type="search" autocomplete="off" placeholder="Søk på navn, IP eller MAC" aria-label="Søk i klienter"><label><input type="checkbox" id="selected">Kun valgte</label></div>
      <div class="clients" role="group" aria-label="Beskyttede klienter"></div>
      <div class="note" id="status" role="status"></div>
    </section>`;
    this.$('#title').oninput=e=>this._change('title',e.target.value);
    this.$('#network').onchange=e=>this._change('config_entry_id',e.target.value);
    this.$('#sorting').onchange=e=>this._change('sort_by',e.target.value);
    const size=this.$('#size');
    size.oninput=()=>{
      const n=size.valueAsNumber,ok=Number.isInteger(n)&&n>=1&&n<=200;
      this.$('#limit').hidden=ok;size.setAttribute('aria-invalid',String(!ok));
      if(ok)this._change('page_size',n);
    };
    size.onblur=()=>{size.value=this._data.page_size;this.$('#limit').hidden=true;size.removeAttribute('aria-invalid')};
    this.$('#controls').onchange=e=>this._change('controls',e.target.checked);
    this.$('#family').onchange=e=>this._change('family_controls',e.target.checked);
    this.$('#find').oninput=()=>this._showClients();
    this.$('#selected').onchange=()=>this._showClients();
    this.$('.clients').onchange=e=>{
      const id=e.target.dataset.tracker;
      if(!id||!/^device_tracker\.[a-z0-9_]+$/.test(id))return;
      const chosen=new Set(this._data.protected_trackers);
      if(e.target.checked)chosen.add(id);else chosen.delete(id);
      this._change('protected_trackers',[...chosen]);
    };
    this.$('.clients').onclick=e=>{if(e.target.id==='retry')this._load(true)};
  }
  setConfig(cfg){
    if(!cfg||typeof cfg!=='object'||(cfg.protected_trackers!==undefined&&
       (!Array.isArray(cfg.protected_trackers)||cfg.protected_trackers.some(id=>typeof id!=='string'||!/^device_tracker\.[a-z0-9_]+$/.test(id)))))throw Error('Kontroller protected_trackers i YAML.');
    this._config={...cfg};
    this._data={...initialConfig(),...cfg};
    const c=this._data;
    for(const [id,val] of [['title',c.title??''],['sorting',c.sort_by],['size',c.page_size]]){
      const el=this.$('#'+id);
      if(el.value!==String(val))el.value=val;
    }
    this.$('#controls').checked=c.controls===true;
    this.$('#family').disabled=!c.controls;
    this.$('#family').checked=c.controls===true&&c.family_controls===true;
    this.$('#access').textContent=!c.controls?'Kortet viser bare status.':c.family_controls?
      'Pause krever bekreftelse med MAC-adresse eller gruppenavn.':'Kun enkeltklienter kan styres. Pause krever de fire siste tegnene i MAC-adressen.';
    this._showNetworks();this._showClients();
  }
  _change(key,value){
    if(!this._config)return;
    const cfg={...this._config,[key]:value};
    // A missing family_controls key on a read-only legacy card must not grant group access.
    if(key==='controls'&&value===true&&cfg.family_controls===undefined)cfg.family_controls=false;
    this.setConfig(cfg);
    this.dispatchEvent(new CustomEvent('config-changed',{detail:{config:{...cfg}},bubbles:true,composed:true}));
  }
  set hass(h){
    const prev=this._h;this._h=h;
    if(typeof h.themes?.darkMode==='boolean')this.style.colorScheme=h.themes.darkMode?'dark':'light';
    if(!prev||h.entities!==prev.entities||h.connected!==prev.connected)this._load();
    if(!prev||prev.devices!==h.devices||this._ids?.some(id=>h.states[id]!==prev.states[id]))this._index();
  }
  connectedCallback(){if(this._h&&!this._signature)this._load()}
  disconnectedCallback(){this._seq++;this._signature=null}
  async _load(force=false){
    const h=this._h;if(!h)return;
    const ids=idsFor(h),sig=JSON.stringify([ids,h.connected]);
    if(!force&&sig===this._signature)return;
    const n=++this._seq;
    this._ids=ids;this._signature=sig;this._loading=true;this._failed=false;this._registry={};
    this._index();
    try{
      if(h.connected===false)throw Error();
      const reg=ids.length?await registry(h,ids):{};
      if(n!==this._seq)return;
      this._registry=reg;
    }catch{if(n===this._seq)this._failed=true}
    finally{if(n===this._seq){this._loading=false;this._index()}}
  }
  _index(){
    const h=this._h,networks=new Map(),clients=[];
    for(const r of Object.values(this._registry)){
      const k=r.config_entry_id,dev=h.devices?.[r.device_id],a=h.states[r.entity_id]?.attributes||{};
      if(!networks.has(k))networks.set(k,'');
      if(r.unique_id.endsWith('_access_points')||r.unique_id.endsWith('_guest_network')||
          (r.unique_id.includes('_family_')&&a.family_group_id)){
        const name=text(dev?.name_by_user)||text(dev?.name);
        if(name)networks.set(k,name);
      }
      if(!r.entity_id.startsWith('device_tracker.'))continue;
      const name=text(a.friendly_name)||text(a.google_wifi_name)||text(r.original_name)||r.entity_id;
      const mac=text(a.mac),ip=text(a.ip);
      clients.push({id:r.entity_id,name,k,mac,ip,words:[name,a.google_wifi_name,ip,mac,macKey(mac),r.entity_id].join(' ').toLowerCase()});
    }
    const labels=[...networks.values()];
    for(const [k,name] of networks){
      if(!name)networks.set(k,'Nettverk · '+k);
      else if(labels.filter(v=>v===name).length>1)networks.set(k,name+' · '+k.slice(-8));
    }
    this._networks=networks;this._clients=clients.sort((a,b)=>collator.compare(a.name,b.name)||collator.compare(a.id,b.id));
    this._showNetworks();this._showClients();
  }
  _showNetworks(){
    if(!this._data)return;
    const sel=this.$('#network'),v=this._data.config_entry_id,nets=new Map(this._networks);
    if(v&&!nets.has(v))nets.set(v,'Lagret nettverk · '+v);
    const html='<option value="">Alle nettverk</option>'+[...nets].sort((a,b)=>collator.compare(a[1],b[1])).map(([id,label])=>
      `<option value="${esc(id)}">${esc(label)}</option>`).join('');
    if(this._netHtml!==html){sel.innerHTML=html;this._netHtml=html}
    sel.value=v;
  }
  _showClients(){
    if(!this._data)return;
    const c=this._data,chosen=new Set(c.protected_trackers),selected=this.$('#selected').checked;
    const query=this.$('#find').value.trim().toLowerCase().split(/\s+/);
    const all=this._clients.slice(),ids=new Set(all.map(x=>x.id));
    for(const id of chosen)if(!ids.has(id))all.push({id,name:id,words:id,missing:true});
    const visible=all.filter(x=>(selected?chosen.has(x.id):!c.config_entry_id||x.k===c.config_entry_id||x.missing)&&
      query.every(w=>x.words.includes(w)));
    const box=this.$('.clients'),focus=this.shadowRoot.activeElement?.dataset?.tracker;
    const html=visible.map(x=>{
      const network=this._networks.size>1?this._networks.get(x.k):'';
      const details=x.missing?'Lagret beskyttelse · klienten er ikke tilgjengelig':[network,x.ip,x.mac].filter(Boolean).join(' · ');
      return `<label class="client"><input type="checkbox" data-tracker="${esc(x.id)}" ${chosen.has(x.id)?'checked':''}><span><strong>${esc(x.name)}</strong><small>${esc(details)}</small>${x.missing?'':'<small>'+esc(x.id)+'</small>'}</span></label>`;
    }).join('')||`<div class="empty">${this._loading?'Henter klienter …':this._failed?'Kunne ikke hente registeret. <button type="button" id="retry">Prøv igjen</button>':selected&&!chosen.size?'Ingen klienter er valgt.':'Ingen klienter funnet.'}</div>`;
    if(this._clientHtml!==html){
      const top=box.scrollTop;
      box.innerHTML=html;this._clientHtml=html;
      if(focus)[...box.querySelectorAll('input')].find(x=>x.dataset.tracker===focus)?.focus({preventScroll:true});
      box.scrollTop=top;
    }
    this.$('.count').textContent=chosen.size+' valgt';
    this.$('#status').textContent=this._failed?'Lagrede valg er beholdt.':selected?'Viser valgte klienter på tvers av nettverk.':'';
  }
}

class FoyerCard extends HTMLElement {
  static getConfigElement(){return document.createElement(EDITOR_TYPE)}
  static getStubConfig(){return initialConfig()}
  set preview(value){this._preview=!!value;if(value)this.close()}
  get preview(){return this._preview||false}

  constructor() {
    super();
    this.attachShadow({mode:'open'});
    this.$=selector=>this.shadowRoot.querySelector(selector);
    this.filter=0; this.page=0; this.reverse=false; this.reg={}; this.seq=0;
    this.pending=new Map(); this.rows=[]; this.groups=[];
  }
  getCardSize(){return 12}
  setConfig(cfg) {
    const c={...initialConfig(),...cfg};
    if (!Array.isArray(c.protected_trackers) || c.protected_trackers.some(id=>typeof id!=='string'||!/^device_tracker\.[a-z0-9_]+$/.test(id)) ||
        typeof c.controls!=='boolean' || typeof c.family_controls!=='boolean' || typeof c.config_entry_id!=='string' || !(Object.hasOwn(sorts,c.sort_by)) ||
        !Number.isInteger(c.page_size) || c.page_size<1 || c.page_size>200) throw Error('Kontroller innstillingene i Google Wifi-kortet.');
    this.cfg=c; this.sort=c.sort_by; this.page=0; this.reverse=false; this.filter=0;
    this.close(); this.seq++; this.signature=null; this.message='';
    this.shadowRoot.innerHTML=`<style>${style}</style><main>
      <header class="flex"><span class="logo">${icon('wifi',28)}</span><h1>${esc(c.title||'Google Wifi')}</h1>
      <span class="hint">${icon('lock',15)} ${c.controls?'Bekreftelse kreves ved pause':'Skrivebeskyttet'}</span></header>
      <div class="stats"></div>
      <div id="families"></div>
      <section>
      <div class="tools">
        <label>${icon('search')}<input id="query" type="search" autocomplete="off" aria-label="Søk etter klienter" placeholder="Søk etter navn, IP, MAC, rom eller gruppe"></label>
        <select id="ap" aria-label="Filtrer på aksesspunkt"></select>
        <select id="policy" aria-label="Filtrer på pause eller styring"><option value="">Alle pausetyper</option><option value="individual">Individuell pause</option><option value="family">Family Wi-Fi-pause</option><option value="both">Begge pauser</option><option value="none">Ingen pause</option><option value="control">Kan styres</option></select>
        <select id="sort" aria-label="Sortering">${sortOptions}</select>
      </div>
      <div id="notice" role="status" hidden></div>
      <div id="result"></div>
      <footer></footer>
      </section>
      <p class="legend">${icon('info',17)}<span>Samlet pause gjelder internett. Klienten kan fortsatt være tilkoblet. En strek betyr at status mangler.</span></p>
      <dialog aria-labelledby="device-title"></dialog>
    </main>`;
    this.$('#sort').value=this.sort;
    this.$('#query').oninput=()=>this.resetPage();
    for(const sel of ['#ap','#policy']) this.$(sel).onchange=()=>this.resetPage();
    this.$('#sort').onchange=e=>{this.sort=e.target.value;this.reverse=false;this.resetPage()};
    this.$('main').onclick=e=>{
      const b=e.target.closest('button');
      if (!b||b.disabled) return;
      const d=b.dataset;
      if ('filter' in d) {this.filter=Number(d.filter);this.resetPage()}
      if (d.id) this.open(d.id);
      if (d.family) this.openFamily(d.family);
      if (d.sort) {
        this.reverse=d.sort===this.sort?!this.reverse:false;
        this.sort=d.sort; this.$('#sort').value=this.sort; this.resetPage();
      }
      if (d.page) {this.page+=Number(d.page);this.render()}
      if (d.clear) {
        for(const s of ['#ap','#policy','#query']) this.$(s).value='';
        this.filter=0; this.resetPage();
      }
    };
    if(this.h) this.hass=this.h;
  }
  resetPage(){this.page=0; this.render()}
  disconnectedCallback(){this.close(); this.seq++;this.signature=null;clearTimeout(this.wake)}
  connectedCallback(){if(this.cfg&&this.h) this.hass=this.h}
  set hass(h) {
    const prev=this.h; this.h=h;
    if (typeof h.themes?.darkMode==='boolean') this.style.colorScheme=h.themes.darkMode?'dark':'light';
    if(!this.cfg) return;
    if (this.signature===null || h.entities!==prev?.entities || h.connected!==prev?.connected) {
      this.ids=idsFor(h);
      const sig=JSON.stringify([this.ids,h.connected]);
      if(sig!==this.signature){
        this.signature=sig; this.close(); this.reg={};this.failed=false;
        const n=++this.seq;
        this.loading=!!(this.ids.length&&h.connected);
        if(this.loading) registry(h,this.ids).then(reg=>{
          if(n!==this.seq)return;
          this.reg=reg;this.loading=false;this.refresh();
        }).catch(()=>{if(n===this.seq){this.failed=true;this.loading=false;this.refresh()}});
        this.refresh();return;
      }
    }
    if(!prev || (!this.ids.length && prev.states!==h.states) || this.ids.some(i=>h.states[i]!==prev.states[i]))this.refresh();
  }
  refresh(){
    this.rows=models(this.h,this.reg,this.cfg);
    this.groups=familyModels(this.h,this.reg,this.cfg);
    if(this.active&&!(this.active.isGroup?this.groups:this.rows).some(r=>r.fingerprint===this.active.fingerprint)){
      this.close();this.message='Status er endret. Åpne dialogen på nytt.';
    }
    for(const [id,p] of this.pending) {
      const r=(p.isGroup?this.groups:this.rows).find(r=>r.id===id);
      if(r&&r.sw===p.sw&&(p.isGroup?r.paused:r.individual)===p.want){
        this.pending.delete(id);
        this.message=p.isGroup?(p.want?'Gruppepause aktivert for '+r.name+'.':'Gruppepausen er fjernet for '+r.name+'. Andre pauser gjelder fortsatt.'):
          r.name+(p.want?' har fått individuell pause.':' har fått fjernet individuell pause.')+
          (!p.want&&r.total?' En annen pause er fortsatt aktiv.':'');
      } else if(Date.now()>=p.until){
        this.pending.delete(id);this.message='Ingen bekreftelse fra Google for '+p.name+'. Kontroller status før du prøver igjen.';
      }
    }
    clearTimeout(this.wake);
    if(this.pending.size) this.wake=setTimeout(()=>this.refresh(),Math.max(50,Math.min(...[...this.pending.values()].map(p=>p.until))-Date.now()+20));
    this.render();
  }
  render() {
    const panel=familyPanel(this.groups,this.pending);
    if(this.familyHTML!==panel || !this.$('#families').children.length){
      this.$('#families').innerHTML=panel;this.familyHTML=panel;
    }
    const rows=this.rows;
    const stats=filters.map(([sym,label,fn],i)=>`<button data-filter="${i}" aria-pressed="${this.filter===i}"><span class="symbol">${icon(sym,23)}</span><span><b>${rows.filter(fn).length}</b>${label}</span></button>`).join('');
    if(stats!==this.statsHTML||!this.$('.stats').children.length){this.$('.stats').innerHTML=stats;this.statsHTML=stats}
    const ap=this.$('#ap'), prior=ap.value;
    const opts=['<option value="">Alle aksesspunkter</option>',...[...new Set(rows.map(r=>r.ap).filter(Boolean))].sort(collator.compare).map(v=>`<option value="${esc(v)}">${esc(v)}</option>`)].join('');
    if(opts!==this.opts||!ap.children.length){ap.innerHTML=opts;this.opts=opts;ap.value=prior;if(ap.selectedIndex<0)ap.selectedIndex=0}
    const words=this.$('#query').value.trim().toLowerCase().split(/\s+/);
    const p=this.$('#policy').value;
    const visible=rows.filter(r=>filters[this.filter][2](r)&&(!ap.value||r.ap===ap.value)&&words.every(w=>r.search.includes(w))&&
      (!p||(p==='both'?r.individual&&r.family:p==='none'?r.total===false:p==='control'?!!r.action:r[p]===true)));
    visible.sort((a,b)=>(this.reverse?-1:1)*collator.compare(by(this.sort,a),by(this.sort,b))||collator.compare(a.name,b.name)||collator.compare(a.id,b.id));
    const size=this.cfg.page_size,count=visible.length;
    this.page=Math.min(this.page,Math.max(0,Math.ceil(count/size)-1));
    const start=this.page*size, end=Math.min(count,start+size);
    const notice=this.$('#notice');
    notice.textContent=!this.h.connected?'Frakoblet Home Assistant. Viser siste kjente status.':
      this.failed?'Kun lesing. Fikk ikke hentet entitetsregisteret. Last inn siden på nytt.':
      this.loading?'Kontrollerer entiteter …':this.message||'';
    notice.hidden=!notice.textContent;
    const th=(key,label)=>`<th scope="col" aria-sort="${key!==this.sort?'none':this.reverse?'descending':'ascending'}"><button data-sort="${key}">${label||sorts[key]}${key===this.sort?(this.reverse?' ↓':' ↑'):''}</button></th>`;
    const body=count?`<table><thead><tr>${th('name')}${th('connection')}${th('ap')}${th('paused')}${th('individual')}${th('family')}<th></th></tr></thead>
      <tbody>${visible.slice(start,end).map(r=>row(r,this.pending.has(r.id))).join('')}</tbody></table>`:
      `<div class="empty">${rows.length?'Ingen treff. <button data-clear="1">Nullstill filtre</button>':this.loading?'Henter klienter …':'Ingen Google Wifi-klienter funnet. Kontroller integrasjonen og aktiverte sporere.'}</div>`;
    if(body!==this.bodyHTML||!this.$('#result').children.length){this.$('#result').innerHTML=body;this.bodyHTML=body}
    this.$('footer').innerHTML=`<span>${count>size?(start+1)+'–'+end+' av '+count:count+' av '+rows.length} klienter</span>
      <span class="flex">${count>size?`<button data-page="-1" ${start===0?'disabled':''}>Forrige</button><button data-page="1" ${end===count?'disabled':''}>Neste</button>`:''}
      <button data-clear="1">Nullstill filtre</button></span>`;
  }
  close(){
    this.active=null;
    this.$('dialog')?.close();
  }
  open(id){
    const r=this.rows.find(x=>x.id===id);
    if(this.preview||!r||this.pending.has(id))return;
    const dlg=this.$('dialog'), pause=r.action==='turn_on';
    this.active=r;
    dlg.innerHTML=`<div class="flex"><h2 id="device-title">${esc(r.name)}</h2><button id="close" aria-label="Lukk">${icon('close')}</button></div>
    <dl>${line('Tilkobling',connection(r))}${line('Aksesspunkt',[r.ap,r.room!==r.ap?r.room:'',r.band].filter(Boolean).join(' · '))}
    ${line('IP-adresse',r.ip)}${line('MAC-adresse',r.mac)}${line('Sist sett',r.last)}
    ${line('Samlet pause',yes(r.total))}${line('Individuell',yes(r.individual))}
    ${line('Family Wi-Fi',yes(r.family))}${line('Grupper',r.groups.join(', ')||'—')}
    ${r.expires!=='—'?line('Oppgitt utløp',r.expires):''}
    ${line('Sporer',r.id)}${line('Klientbryter',r.sw)}${line('Kortversjon','4.1')}</dl>
    ${r.reason?`<p class="note">${esc(r.reason)}</p>`:pause?
      `<p class="note caution">Du er i ferd med å pause internett for <strong>${esc(r.name)}</strong>. Det er ingen automatisk tidsgrense i dette kortet. Pass på at du ikke mister tilgangen til Home Assistant.</p>
      <label for="code">Skriv de fire siste tegnene i MAC-adressen uten kolon</label>
      <input id="code" autocomplete="off" spellcheck="false" autocapitalize="characters" placeholder="4 tegn" maxlength="4">`:
      `<p class="note">Du fjerner bare den individuelle pausen. ${r.family===true?'Family Wi-Fi er fortsatt på pause.':'Eventuelle gruppepauser vil fortsatt gjelde.'}</p>`}
    <div class="actions"><button id="cancel" autofocus>${r.action?'Avbryt':'Lukk'}</button>
    ${r.action?`<button class="submit ${pause?'danger':''}" ${pause?'disabled':''}>${pause?'Sett internett på pause':'Fjern individuell pause'}</button>`:''}</div>`;
    dlg.oncancel=()=>{this.active=null};
    this.$('#cancel').onclick=this.$('#close').onclick=()=>this.close();
    if(r.action){
      const submit=this.$('.submit'), code=this.$('#code');
      const valid=()=>!pause||code.value.toUpperCase()===r.mac.replaceAll(':','').slice(-4);
      if(code)code.oninput=()=>{submit.disabled=!valid()};
      submit.onclick=()=>{if(valid()&&this.active===r&&dlg.open&&!submit.disabled){submit.disabled=true;this.applyChange(r)}};
    }
    dlg.showModal();
  }
  openFamily(id){
    const r=this.groups.find(x=>x.id===id);
    if(this.preview||!r||this.pending.has(id))return;
    const dlg=this.$('dialog'),pause=r.action==='turn_on';
    this.active=r;
    const members=r.members.map(v=>`<li><div>${esc(v.name)}<small>${esc(v.id)}</small></div><span class="sub">${connection(v)}</span></li>`).join('');
    dlg.innerHTML=`<div class="flex"><h2 id="device-title">Family Wi-Fi · ${esc(r.name)}</h2><button id="close" aria-label="Lukk">${icon('close')}</button></div>
      <dl>${r.network?line('Nettverk',r.network):''}${line('Gruppepause',yes(r.paused))}${line('Gruppebryter',r.sw)}${line('Kortversjon','4.1')}</dl>
      <strong>Medlemmer · ${r.online} av ${r.count} tilkoblet</strong>
      <ul class="members">${members}</ul>
      ${r.reason?`<p class="note">${esc(r.reason)}</p>`:pause?
      `<p class="note caution">Du pauser internett for hele gruppen <strong>${esc(r.name)}</strong>. Dette gjelder også frakoblede enheter når de kobler seg til igjen. Kontroller at du fortsatt vil ha tilgang til Home Assistant.</p>
      <label for="group-code">Skriv <strong>${esc(r.name)}</strong> for å bekrefte</label>
      <input id="group-code" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="Gruppenavn">`:
      `<p class="note">Du fjerner gruppepausen for <strong>${esc(r.name)}</strong>. Individuelle pauser og pauser i andre grupper gjelder fortsatt. Tidsplanene endres ikke.</p>`}
      <div class="actions"><button id="cancel" autofocus>${r.action?'Avbryt':'Lukk'}</button>
      ${r.action?`<button class="submit ${pause?'danger':''}" ${pause?'disabled':''}>${pause?'Sett gruppen på pause':'Fjern gruppepause'}</button>`:''}</div>`;
    dlg.oncancel=()=>{this.active=null};
    this.$('#cancel').onclick=this.$('#close').onclick=()=>this.close();
    if(r.action){
      const submit=this.$('.submit'), code=this.$('#group-code');
      const valid=()=>!pause||code.value.trim().normalize('NFC')===r.name.normalize('NFC');
      if(code)code.oninput=()=>{submit.disabled=!valid()};
      submit.onclick=()=>{if(valid() && this.active===r && dlg.open && !submit.disabled){submit.disabled=true;this.applyChange(r)}};
    }
    dlg.showModal();
    dlg.scrollTop=0;
  }
  async applyChange(r){
    if(this.preview||!r.action||this.pending.has(r.id))return;
    this.close();
    const token={isGroup:!!r.isGroup,want:r.action==='turn_on',sw:r.sw,until:Date.now()+90000,name:r.name};
    this.pending.set(r.id,token);
    this.message='Kontrollerer '+r.name+' …';this.refresh();
    const n=this.seq;
    let sent=false;
    try {
      // En ny kontroll etter bekreftelsen. Ingen gjenbruk av et gammelt mål.
      const reg=await registry(this.h,idsFor(this.h));
      if(this.preview||!reg[r.id]||!reg[r.sw]||n!==this.seq||!this.isConnected||!this.h.connected||
        this.pending.get(r.id)!==token||Date.now()>token.until-75000||
        !(r.isGroup?familyModels:models)(this.h,reg,this.cfg).some(x=>x.fingerprint===r.fingerprint&&x.action===r.action)) throw Error();
      sent=true;
      this.message='Venter på at Google skal bekrefte endringen for '+r.name+' …';this.render();
      await this.h.callService('switch',r.action,{}, {entity_id:r.sw});
    } catch {
      if(this.pending.get(r.id)===token){
        this.pending.delete(r.id);
        this.message=sent?'Fikk ikke bekreftet kommandoen. Kontroller status i Google Home.':'Kontrollen av enheten eller gruppen mislyktes. Ingen kommando sendt. Last inn siden på nytt.';
      }
    }
    this.refresh();
  }
}
const style=`
:host{display:block;container-type:inline-size;--bg:var(--card-background-color,#fff);--ink:var(--primary-text-color,#192d38);--muted:var(--secondary-text-color,#586b78);--line:color-mix(in srgb,var(--ink) 13%,var(--bg));--tint:color-mix(in srgb,var(--ink) 3%,var(--bg));--teal:light-dark(#006960,#58ddce);--soft:color-mix(in srgb,var(--teal) 9%,var(--bg));--gold:light-dark(#95500a,#ffc16c);--pale:color-mix(in srgb,var(--gold) 11%,var(--bg));color-scheme:var(--ha-color-scheme,light dark)}
*{box-sizing:border-box}
main{max-width:1480px;margin:auto;padding:26px 28px 16px;font:14px/1.42 var(--primary-font-family,Roboto,Arial,sans-serif);color:var(--ink);font-variant-numeric:tabular-nums}
h1,h2,p{margin:0}h1{font-size:27px;font-weight:600;letter-spacing:-.8px}h2{font-size:21px;overflow-wrap:anywhere;flex:1}
.flex,.tools,.actions,footer,.legend,.hint,.detail,.badge,.symbol,.device,.logo,.stats button,label:has(input){display:flex;align-items:center;gap:10px}
svg,.symbol,.logo,.device{flex:none}.logo,.symbol,.device{justify-content:center}
header{margin-bottom:22px}.logo{color:white;background:#00786d;width:43px;height:43px;border-radius:14px}
.hint{margin-left:auto;color:var(--muted);font-size:13px;gap:6px}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:18px}
button,input,select{font:inherit;color:inherit;background:transparent;border:none}
button,select{cursor:pointer}button:disabled{cursor:default;opacity:.48}
button{font-weight:500;padding:8px;border-radius:8px}
button:hover:not(:disabled){background:var(--soft);color:var(--teal)}
:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
section,.stats button,dialog{background:var(--bg);border-radius:16px;border:1px solid var(--line);box-shadow:0 2px 4px #17273505}
.stats button{text-align:left;gap:16px;padding:18px 22px;color:var(--muted);font-weight:400}
.stats button[aria-pressed=true]{box-shadow:inset 0 0 0 1px var(--teal);border-color:var(--teal);background:var(--soft);color:var(--teal)}
.stats b{color:var(--ink);display:block;font-size:28px;line-height:1.1;letter-spacing:-.5px;margin-bottom:3px;font-weight:600}
.symbol{width:43px;height:43px;border-radius:50%;color:var(--teal);background:var(--soft)}
[aria-pressed=true] .symbol{background:#00786d;color:white}
[aria-pressed=false][data-filter="2"] .symbol{background:var(--tint);color:var(--muted)}
[aria-pressed=false][data-filter="3"] .symbol,.warn{color:var(--gold);background:var(--pale)}
.tools{padding:18px 20px;gap:12px}
.tools label,select,#code{border:1px solid var(--line);border-radius:10px;background:var(--bg);padding:0 12px;min-width:0;height:43px}
.tools label{flex:1;color:var(--muted);gap:8px}
.tools label:focus-within{outline:2px solid var(--teal)}
input[type=search]{height:100%;width:100%;min-width:0;outline:none;color:var(--ink)}
input::placeholder{color:var(--muted);opacity:1}select{max-width:22%;padding-right:10px}
#sort{max-width:20%}section{overflow:hidden}
table{border-collapse:collapse;width:100%;text-align:left;table-layout:fixed}
th,td{border-block:1px solid var(--line);padding:14px 8px;overflow-wrap:anywhere}
th{background:var(--tint);font-size:13px;color:var(--muted);padding-block:3px}
th button{padding:10px 0;text-align:left}
th:first-child,td:first-child{width:21%;padding-left:21px}
th:nth-child(2){width:17%}th:nth-child(3){width:15%}th:nth-child(4){width:14%}th:nth-child(5){width:11%}th:last-child{width:119px}
td.end{padding-right:20px}.device{width:37px;height:37px;border-radius:11px;background:var(--tint);color:var(--muted)}
strong{font-weight:550}small,.sub{color:var(--muted)}small{display:block;font-size:12px;line-height:1.45;margin-top:3px}small:empty{display:none}
.dot{display:inline-block;border-radius:50%;background:var(--muted);height:8px;width:8px;margin-right:7px}.green{background:#11a27c}
.badge{font-size:12.5px;line-height:18px;font-weight:500;width:fit-content;gap:5px;padding:5px 10px;border-radius:18px}
.ok{color:var(--teal);background:var(--soft)}.amber{color:var(--gold);font-weight:550}
.detail{font-size:13px;justify-content:center;margin-left:auto;min-width:86px;color:var(--muted);border:1px solid var(--line);gap:5px;padding:8px 9px}
.detail.primary{color:var(--teal);border-color:color-mix(in srgb,var(--teal) 36%,var(--bg))}
footer{justify-content:space-between;padding:9px 20px;font-size:13px;color:var(--muted)}footer button,.empty button{color:var(--teal)}
.legend{font-size:13px;color:var(--muted);margin:16px 3px;gap:7px}.empty{padding:36px;text-align:center}
#notice,.note{padding:13px 20px;background:var(--soft);color:var(--teal)}
dialog{width:min(460px,96vw);max-height:91dvh;padding:22px;color:var(--ink);box-shadow:0 18px 72px #08152244}
.family{margin-bottom:18px;padding:16px 20px 18px}
.family h2{font-size:16px;margin:0 0 12px}
.group-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:10px}
.family-tile{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;background:var(--tint);border:1px solid var(--line);border-radius:12px;padding:12px 15px}
.group-name,.members div{min-width:0;overflow-wrap:anywhere}
.group-name strong{font-size:15px}
.group-name small,.members small{display:block;margin:2px 0 0}
.group-name small:empty,.members small:empty{display:none}
.family-tile .badge{justify-self:end}
.family-tile .detail{background:var(--bg);min-height:39px}
.member-count{color:var(--muted);font-size:13px}
.members{list-style:none;padding:0;margin:7px 0 10px;max-height:30dvh;overflow:auto}
.members li{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid var(--line)}
.members .sub{font-size:12px}
#group-code{display:block;margin-top:6px;width:100%;border:1px solid var(--line);border-radius:10px;padding:0 12px;min-height:44px;font-size:16px}
@container(max-width:600px){.family{padding:12px;margin-bottom:10px}.family-tile{padding:10px;gap:6px}.member-count{font-size:12px}.family-tile .detail{min-height:42px}}
dialog::backdrop{background:#07182288}
dl{display:grid;grid-template-columns:103px 1fr;gap:5px;font-size:13px}dt{color:var(--muted)}dd{text-align:right;overflow-wrap:anywhere;margin:0}
.note{border-radius:10px;padding:12px;margin:15px 0}.caution{color:var(--gold);background:var(--pale)}
#code{margin-top:6px;width:100%;font-size:16px;text-transform:uppercase;letter-spacing:2px}
.actions{margin-top:16px;justify-content:flex-end}.actions button{padding:11px 15px}.actions .submit{background:#006960;color:white}.actions .danger{background:#a94619}
.actions .submit:hover:not(:disabled){background:#004740;color:white}.actions .danger:hover:not(:disabled){background:#8b3010}
@container(max-width:1100px){main{padding:18px 12px}.tools{gap:6px;padding:14px 12px}.tools select{padding-inline:5px}.stats button{padding:13px;gap:10px}.stats{gap:8px}th,td{padding-inline:5px}th:first-child,td:first-child{padding-left:12px}.device{display:none}main{font-size:13px}th{font-size:12px}.badge{padding:5px 6px;font-size:12px}.connect small{font-size:11px}}
@container(max-width:920px){
  table,tbody{display:block}thead{display:none}tbody{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(330px,100%),1fr));gap:12px;padding:0 12px 12px}
  tr{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;border:1px solid var(--line);border-radius:12px;padding:12px;gap:4px}
  td,td:first-child,td.end{display:block;border:0;padding:0;width:auto}td.connect{grid-row:2;grid-column:1/-1;margin-bottom:6px;border-bottom:1px solid var(--line);padding-bottom:10px}
  td.end{grid-column:2;grid-row:1}td[data-label]{display:flex;align-items:center;grid-column:1/-1;gap:5px;flex-wrap:wrap;padding:3px 0}
  td[data-label]::before{content:attr(data-label);color:var(--muted);margin-right:auto}
  small{display:inline;margin-left:5px}.client small{display:block;margin-left:0}.device{display:flex}
  .stats{grid-template-columns:1fr 1fr}.stats button{padding:9px 13px}.stats b{font-size:21px}.tools{display:grid;grid-template-columns:1fr 1fr;padding:12px;gap:8px}
  .tools label{grid-column:1/-1}select{max-width:100%;width:100%;padding:0 6px}#sort{max-width:100%;display:block;grid-column:1/-1}
  footer{border-top:1px solid var(--line);padding:6px 12px;flex-wrap:wrap;gap:2px}.hint{display:none}.legend{align-items:flex-start}.detail{min-height:42px}
  #notice{margin:0 12px 12px;border-radius:8px}
}
@container(max-width:520px){
  main{padding:13px 8px}header{margin:0 4px 14px}.stats{margin-bottom:10px}.symbol,.logo{width:35px;height:35px}h1{font-size:23px}
  .stats button{font-size:12px;padding:10px 8px}input[type=search]{font-size:16px}input::placeholder{font-size:13px}
  .actions{gap:4px}.actions button{padding:11px 10px}.device{display:none}dialog{padding:16px}.legend{font-size:12px}
}
`;
if(!customElements.get(EDITOR_TYPE))customElements.define(EDITOR_TYPE,FoyerEditor);
if(!customElements.get(CARD_TYPE))customElements.define(CARD_TYPE,FoyerCard);
window.customCards=window.customCards||[];
if(!window.customCards.some(x=>x.type===CARD_TYPE))window.customCards.push({
  type:CARD_TYPE,name:'Google Wifi Foyer',preview:false,
  description:'Søk etter nettverksklienter og styr internettpauser for klienter og Family Wi-Fi-grupper.',
  documentationURL:'https://github.com/bkflatekvaal/ha-google-wifi-foyer/blob/main/docs/dashboard-card.md'
});
