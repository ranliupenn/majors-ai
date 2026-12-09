'use strict';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (value, digits=1) => value == null ? 'N/A' : Number(value).toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits});
const count = value => fmt(value,0);
const normalized = value => String(value).toLowerCase().replace(/[^a-z0-9.]+/g,' ').trim();
const colors = {full:'#C56830',ba:'#2E6FA7',acs:'#263F49'};
const metricColors = {C_work:'#8270A3',A:'#C56830',U:'#2E6FA7',R:'#586872'};
const metricTextColors = {C_work:'#6F548F',A:'#A45325',U:'#245F92'};
const scopeLabels = {full:'Linked occupations',ba:"Bachelor's-or-below entry occupations",acs:'Observed destinations: ACS'};
const scopeDescriptions = {
  full:"All scored occupational links in the project's CIP-to-occupation crosswalk. This linked universe is the default; it is not every possible career.",
  ba:"Linked occupations with known typical entry education of a bachelor's degree or below. Prior experience remains unrestricted.",
  acs:'ACS occupational estimates for the corresponding undergraduate degree field.'
};
const metricLabels = {C_work:'Work-related exposure',A:'Automation exposure, all contexts',U:'Augmentation exposure, all contexts',C:'Total exposure, all contexts',R:'Automation share, all contexts'};
const groupNames = {total:'All completions',men:'Men',women:'Women',white:'White',black:'Black',asian:'Asian',hispanic:'Hispanic',white_men:'White men',white_women:'White women',black_men:'Black men',black_women:'Black women',asian_men:'Asian men',asian_women:'Asian women',hispanic_men:'Hispanic men',hispanic_women:'Hispanic women'};
const state = {view:'find',pattern:'majors',scope:'full',selected:[],query:'',field:'',searchOpen:false,limit:8,patternQuery:'',patternField:'',minimum:0,patternLimit:8,scatterRange:'focus'};
let data, byCip;
const delivery=window.DASHBOARD_DELIVERY??null;
const pendingMajors=new Set();
let selectionGeneration=0;
state.destinationOpen=new Set();state.destinationLimits=new Map();state.linkedRelease=null;
const rankMetrics = ['C_work','A','U'];
const metricReferences = Object.fromEntries(rankMetrics.map(metric=>[metric,{}]));
const workReferences = metricReferences.C_work;
const rankTieTolerance = 1e-9;
const tooltip = $('#tooltip');
function notice(message='') { $('#status').textContent=message; }
function renderReleaseMetadata() {
  const meta=data.metadata;
  if(!meta) return;
  scopeDescriptions.acs=`Survey-based destinations for broader degree fields in ${meta.acs_period_label}. Related majors share their field’s estimate.`;
  $('#ai-vintage').textContent=`AI interaction evidence: ${meta.ai_vintage_label}.`;
  $('#acs-definition').textContent=`Occupations reported by the survey’s sample of employed graduates with ${meta.acs_degree_label}, using pooled ${meta.acs_period_label} American Community Survey data. Estimates are calculated for broader undergraduate degree fields, so related majors share the same score.`;
  $('#snapshot-label').textContent=`Data snapshot: ${meta.snapshot_label}`;
  if(meta.citations) {
    $('#how-to-cite').innerHTML=meta.citations.html;
    $('#print-citation').innerHTML=meta.citations.print_html;
  }
  const fields=new Set(data.broad_fields.map(row=>row.field)).size;
  $('#field-method-note').textContent=`The ${fields} displayed fields have at least ${count(meta.broad_min_full_completions)} linked-scope completions. Each scope uses its own supported population; means are completion-weighted.`;
}
function revealAboutAnchor() {
  const hash=window.location?.hash;
  if(hash==='#how-to-cite'||hash==='#about-sources')$('#about-sources').open=true;
  if(hash==='#about')$('#about-heading').focus({preventScroll:true});
  if(hash==='#how-to-cite')$('#how-to-cite').scrollIntoView({block:'start'});
}
function profileLink() {
  const canonical=data.metadata.citations.explorer.url;
  const base=(canonical&&canonical.startsWith('https://')?canonical:window.location?.href??'').split(/[?#]/)[0];
  return base+'?majors='+encodeURIComponent(state.selected.join(','))+'&scope='+encodeURIComponent(state.scope)+'&release='+encodeURIComponent(data.metadata.release_id);
}
function shareProfiles() {
  if(pendingMajors.size||!state.selected.length)return;
  $('#share-panel').hidden=false;$('#share-url').value=profileLink();$('#share-url').focus();$('#share-url').select?.();
  const clipboard=window.navigator?.clipboard;
  if(clipboard?.writeText)return clipboard.writeText($('#share-url').value).then(()=>notice('Comparison link copied.')).catch(()=>notice('Select and copy the link below.'));
  notice('Select and copy the link below.');
}
function parseProfileLink(search) {
  const values=Object.create(null);
  for(const piece of String(search).slice(0,3000).replace(/^\?/,'').split('&')) {
    const index=piece.indexOf('=');if(index<0)continue;
    try{values[decodeURIComponent(piece.slice(0,index))]=decodeURIComponent(piece.slice(index+1).replace(/\+/g,' '));}catch(error){}
  }
  const majors=[...new Set((values.majors??'').split(',').filter(cip=>/^\d{2}\.\d{4}$/.test(cip)&&Object.hasOwn(byCip,cip)))].slice(0,3);
  return {majors,scope:Object.hasOwn(scopeLabels,values.scope)?values.scope:'full',release:/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(values.release??'')?values.release:null};
}
function mergeProfile(profile) {
  Object.assign(byCip[profile.program.cip],profile.program);
  if(profile.acs_field)data.acs_fields[profile.acs_field.code]=profile.acs_field;
}
function restoreProfileLink(search) {
  const link=parseProfileLink(search);
  if(!link.majors.length)return Promise.resolve();
  const generation=++selectionGeneration;
  state.selected=[];state.scope=link.scope;state.linkedRelease=link.release;pendingMajors.clear();
  const jobs=link.majors.map(cip=>{
    pendingMajors.add(cip);
    return delivery?delivery.loadProfile(cip).then(profile=>{mergeProfile(profile);return cip;}):Promise.resolve(cip);
  });
  renderWorkspace();notice('Loading shared major profiles…');
  return Promise.allSettled(jobs).then(results=>{
    if(generation!==selectionGeneration)return;
    pendingMajors.clear();state.selected=results.filter(result=>result.status==='fulfilled').map(result=>result.value);
    state.searchOpen=false;renderWorkspace();renderSearch();setView('find');
    notice(results.some(result=>result.status==='rejected')?'Some shared profiles could not load. Search for the missing major to retry.':'Shared major profiles loaded.');
    $('#workspace').scrollIntoView({block:'start'});
  });
}
function fieldDomain(metric) {
  const rows=data.broad_fields.filter(row=>metric==='R'?row.metric==='R':row.metric!=='R');
  const values=rows.flatMap(row=>['estimate','p25_points','p75_points','ci_low','ci_high'].map(key=>row[key])).filter(value=>value!=null);
  return {min:Math.min(0,Math.floor(Math.min(...values)/10)*10),max:Math.max(metric==='R'?100:50,Math.ceil(Math.max(...values)/10)*10)};
}
function programTitle(program) { return program.title?.trim() || `Program CIP ${program.cip}`; }
function metricNumber(value,metric,suffix='') { return `<span class="metric-number${suffix==='%'?' percentile-number':''}" style="color:${metricTextColors[metric]}" data-value-metric="${metric}">${fmt(value)}${esc(suffix)}</span>`; }
function acsField(program) { return data.acs_fields[program.acs_field_code] ?? null; }
function score(program,scope=state.scope) {
  if(scope!=='acs') return program.scores[scope] ?? null;
  const field=acsField(program);
  return field ? Object.fromEntries(Object.entries(field.metrics).map(([metric,row])=>[metric,row.estimate])) : null;
}
function hasEstimate(program,scope=state.scope) { return delivery ? Boolean(program.availability?.[scope]) : Boolean(score(program,scope)); }
function positionInReference(value,values) {
  if(value==null||!Number.isFinite(value)||!values.length) return null;
  const below=values.filter(other=>other<value-rankTieTolerance).length;
  const tied=values.filter(other=>Math.abs(other-value)<=rankTieTolerance).length;
  return {percentile:100*below/values.length,below,tied,total:values.length};
}
function metricRelativePosition(program,metric,scope=state.scope) {
  if(delivery) return program.ranks?.[scope]?.[metric]??null;
  const value=score(program,scope)?.[metric];
  const position=positionInReference(value,metricReferences[metric]?.[scope]??[]);
  return position ? {...position,unit:scope==='acs'?'supported ACS degree fields':'supported majors',reference:scope==='acs'?'eligible_acs_degree_fields':'supported_cip_programs'} : null;
}
function workRelativePosition(program,scope=state.scope) { return metricRelativePosition(program,'C_work',scope); }
function relativePositionMarkup(program) {
  const position=workRelativePosition(program);
  if(!position) return '';
  const statement=position.below===0 ? `No ${position.unit} have lower exposure.` : `Higher exposure than ${metricNumber(position.percentile,'C_work','%')} of ${position.unit}.`;
  return `<div class="relative-position"><span class="relative-label">Compared with other ${state.scope==='acs'?'degree fields':'majors'}</span><strong>${statement}</strong><span>Reference: ${count(position.total)} ${position.unit}. ${state.scope==='acs'?'Shared field rank.':esc(scopeLabels[state.scope])+'.'}</span></div>`;
}
function relativePositionDetail(program) {
  const position=workRelativePosition(program);
  if(!position) return '';
  return `<p><b>Work-related exposure percentile comparison:</b> ${count(position.below)} of ${count(position.total)} ${position.unit} have strictly lower scores; ${count(position.tied)} have the same score, including this ${state.scope==='acs'?'field':'major'}. Each ${state.scope==='acs'?'eligible ACS field':'supported major'} counts once. The reference stays fixed when you search, filter, or choose comparison majors. Ties within 0.000000001 point are treated as equal. This rank is descriptive and does not incorporate sampling uncertainty.</p>`;
}
function modeRelativePositionMarkup(program,metric) {
  const position=metricRelativePosition(program,metric);
  if(!position) return '';
  const label=metric==='A'?'automation':'augmentation';
  const statement=position.below===0 ? `No ${position.unit} have lower ${label} exposure.` : `Higher ${label} exposure than ${metricNumber(position.percentile,metric,'%')} of ${position.unit}.`;
  return `<p class="mode-rank" data-rank-metric="${metric}"><strong>${statement}</strong></p>`;
}
function modeRelativePositionDetails(program) {
  const rows=[['A','Automation'],['U','Augmentation']].map(([metric,label])=>{
    const position=metricRelativePosition(program,metric);
    if(!position) return '';
    const statement=position.below===0 ? 'No reference scores are lower.' : `Higher than ${metricNumber(position.percentile,metric,'%')} of ${position.unit}.`;
    return `<div><dt>${label} exposure, all contexts</dt><dd>${statement}<span>${count(position.below)} of ${count(position.total)} have lower scores; ${count(position.tied)} are tied, including this ${state.scope==='acs'?'field':'major'}.</span></dd></div>`;
  }).filter(Boolean);
  if(!rows.length) return '';
  return `<section class="mode-percentiles" aria-label="Automation and augmentation percentile reference details"><h4>Automation and augmentation percentile details</h4><dl>${rows.join('')}</dl><p>Each measure is ranked within its own distribution, using equal weight for each ${state.scope==='acs'?'eligible ACS degree field':'supported major'} under ${esc(scopeLabels[state.scope].toLowerCase())}. These ranks stay fixed when filtering. Use the point scores to compare automation and augmentation amounts; their percentile ranks describe different distributions.</p></section>`;
}
function scopeTag(scope) { return `<span class="scope-tag"><i class="shape ${scope}" aria-hidden="true"></i>${scopeLabels[scope]}</span>`; }
function setView(view) {
  state.view=view; tooltip.hidden=true;
  $('#find-view').hidden=view!=='find'; $('#patterns-view').hidden=view!=='patterns';
  $$('[data-view]').forEach(button=>{const active=button.dataset.view===view;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');});
  if(view==='patterns') renderPattern();
}
function setPattern(pattern,render=true) {
  state.pattern=pattern; tooltip.hidden=true;
  $$('[data-pattern]').forEach(button=>{const active=button.dataset.pattern===pattern;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  ['majors','fields','groups'].forEach(name=>$('#'+name+'-pattern').hidden=name!==pattern);
  if(render)renderPattern();
}
function matches(program,query) {
  const q=normalized(query);
  if(!q) return true;
  const exactAliases={cs:'computer science',it:'information technology',ict:'information technology'};
  const expanded=exactAliases[q] ?? (q==='comp sci'?'computer science':q);
  if(['teaching','teacher','teachers'].includes(q)) return program.field==='Education'||normalized(program.title).includes(q);
  const haystack=normalized(`${programTitle(program)} ${program.field} ${program.cip}`);
  return expanded.split(/\s+/).every(word=>haystack.includes(word));
}
function matchingPrograms(query=state.query,field=state.field,minimum=0) {
  const q=normalized(query);
  return data.programs.filter(program=>(!field||program.field===field)&&program.total>=minimum&&matches(program,query)).sort((a,b)=>{
    const priority=program=>!q?0:normalized(programTitle(program))===q||program.cip===q||(q==='cs'&&program.cip==='11.0701')?2:normalized(programTitle(program)).startsWith(q)?1:0;
    return priority(b)-priority(a)||Number(hasEstimate(b))-Number(hasEstimate(a))||b.total-a.total||programTitle(a).localeCompare(programTitle(b));
  });
}
function resultMarkup(program) {
  const chosen=state.selected.includes(program.cip),loading=pendingMajors.has(program.cip),blocked=state.selected.length+pendingMajors.size>=3&&!chosen;
  return `<button type="button" class="result" data-choose="${program.cip}" ${blocked||loading?'disabled':''} aria-label="${chosen?'Open':'Add'} ${esc(programTitle(program))}, CIP ${program.cip}"><span>${esc(programTitle(program))}<small>${esc(program.field)} · CIP ${program.cip}${hasEstimate(program)?'':' · No estimate for the current destination definition'}</small></span><span>${chosen?'Selected ✓':loading?'Loading…':blocked?'3 selected or loading':'View profile →'}</span></button>`;
}
function bindChoices(root) { root.querySelectorAll('[data-choose]').forEach(button=>button.addEventListener('click',()=>addProgram(button.dataset.choose))); }
function renderSearch() {
  $('#search-results').setAttribute('aria-busy',String(pendingMajors.size>0));
  $('#search-panel').hidden=!state.searchOpen;
  $('#search').setAttribute('aria-expanded',String(state.searchOpen));
  $('#suggestions').hidden=state.selected.length>0||state.searchOpen;
  if(!state.searchOpen) return;
  const rows=matchingPrograms();
  $('#result-count').textContent=`${count(rows.length)} matching ${rows.length===1?'major':'majors'}${state.selected.length===3?' · Three majors selected; remove one to add another.':''}`;
  $('#search-results').innerHTML=rows.slice(0,state.limit).map(resultMarkup).join('')||'<p class="empty">No matching major. Try a broader subject or choose another field.</p>';
  $('#more-results').hidden=state.limit>=rows.length;
  bindChoices($('#search-results'));
}
function openSearch() {
  state.searchOpen=true; renderSearch(); $('#search').focus(); $('#search').scrollIntoView({behavior:'smooth',block:'nearest'});
}
function addProgram(cip) {
  if(!byCip[cip]) return;
  if(!state.selected.includes(cip)&&!pendingMajors.has(cip)&&state.selected.length+pendingMajors.size>=3){notice('Three majors are selected or loading. Remove one to compare another.');return;}
  if(delivery&&!delivery.profileReady(cip)) return loadMajor(cip);
  if(!state.selected.includes(cip)) {
    if(state.selected.length>=3) { notice('Three majors are selected. Remove one to compare another.'); return; }
    state.selected.push(cip);
  }
  notice(); state.searchOpen=false; state.query=''; state.field='';
  $('#search').value=''; $('#field').value=''; $('#browse-panel').hidden=true; $('#browse-toggle').setAttribute('aria-expanded','false');
  renderSearch(); renderWorkspace(); setView('find');
  const profile=$('#profile-'+cip.replace('.','-'));
  if(profile) { profile.focus({preventScroll:true}); profile.scrollIntoView({behavior:'smooth',block:'nearest'}); }
}
function loadMajor(cip) {
  if(pendingMajors.has(cip)) return;
  if(state.selected.length+pendingMajors.size>=3) { notice('Three majors are selected or loading. Remove one to compare another.'); return; }
  const generation=selectionGeneration;
  pendingMajors.add(cip);updateProfileActions();renderSearch();
  notice(`Loading ${programTitle(byCip[cip])}…`);
  return delivery.loadProfile(cip).then(profile=>{
    mergeProfile(profile);
    if(generation!==selectionGeneration)return;
    pendingMajors.delete(cip);
    addProgram(cip);updateProfileActions();
    if(pendingMajors.size)notice('Loading another major…');
  }).catch(error=>{
    if(generation!==selectionGeneration)return;
    pendingMajors.delete(cip);updateProfileActions();renderSearch();
    notice('This major could not load. Please check your connection, then select it again to retry.');
  });
}
function removeProgram(cip) {
  state.destinationOpen.delete(cip);
  for(const key of state.destinationLimits.keys())if(key.startsWith(cip+':'))state.destinationLimits.delete(key);
  state.selected=state.selected.filter(selected=>selected!==cip); notice();
  if(!state.selected.length) state.scope='full';
  renderWorkspace(); renderSearch();
}
function startOver() {
  selectionGeneration++;pendingMajors.clear();
  state.destinationOpen.clear();state.destinationLimits.clear();state.linkedRelease=null;$('#share-panel').hidden=true;
  Object.assign(state,{view:'find',pattern:'majors',scope:'full',selected:[],query:'',field:'',searchOpen:false,limit:8,patternQuery:'',patternField:'',minimum:0,patternLimit:8,scatterRange:'focus'});
  for(const id of ['search','field','pattern-search','pattern-field'])$('#'+id).value='';
  $('#minimum').value=0;$('#scatter-range').value='focus';$('#scope-metric').value='C_work';
  $('#field-metric').value='C_work';$('#group-set').value='gender';$('#group-metric').value='C_work';
  $('#browse-panel').hidden=true;$('#browse-toggle').setAttribute('aria-expanded','false');
  $('#destination-comparison').open=false;
  setView('find');setPattern('majors',false);renderWorkspace();renderSearch();
  notice('Selections cleared. Start with another major.');
  $('#search').focus();$('#search-form').scrollIntoView({behavior:'smooth',block:'center'});
}
function inkStrokeGeometry(value) {
  if(value==null||!Number.isFinite(value)) return null;
  if(value<0||value>100) throw RangeError('Exposure points must be between 0 and 100.');
  const start=4,width=value*3.92,end=start+width,x=fraction=>start+width*fraction;
  const wash=value===0?'':`M${start},14.6 L${x(.035)},12.1 C${x(.15)},9.6 ${x(.24)},12.2 ${x(.36)},10.9 C${x(.50)},9.9 ${x(.63)},12.5 ${x(.73)},12.1 L${x(.88)},13.3 L${end},16 L${x(.91)},18.3 C${x(.72)},19.8 ${x(.61)},17.9 ${x(.47)},19.7 C${x(.29)},20.1 ${x(.19)},18.2 ${x(.075)},19.2 L${start},17.2 Z`;
  const body=value===0?'':`M${start},15.3 C${x(.18)},12.4 ${x(.28)},14.2 ${x(.45)},13.6 C${x(.64)},12.6 ${x(.81)},15.2 ${end},16 C${x(.78)},17.8 ${x(.55)},17.1 ${x(.37)},17.9 C${x(.21)},17.7 ${x(.10)},16.7 ${start},16.9 Z`;
  const bristle=value===0?'':`M${x(.04)},16.2 C${x(.25)},14.8 ${x(.47)},17.1 ${x(.70)},15.9 L${x(.95)},16.2`;
  return {start,end,width,wash,body,bristle,thickness:2};
}
function pixelRobot(color) {
  return `<svg class="pixel-robot" viewBox="0 0 24 28" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges" focusable="false"><g fill="#213b47"><rect x="10" y="0" width="4" height="4"/><rect x="11" y="4" width="2" height="3"/><path d="M6,7 L18,7 L18,8 L20,8 L20,10 L21,10 L21,13 L24,13 L24,19 L21,19 L21,23 L19,23 L19,25 L5,25 L5,23 L3,23 L3,19 L0,19 L0,13 L3,13 L3,10 L4,10 L4,8 L6,8 Z"/><rect x="6" y="24" width="4" height="4"/><rect x="14" y="24" width="4" height="4"/></g><g fill="${color}"><rect x="11" y="1" width="2" height="2"/><path d="M6,8 L18,8 L18,9 L19,9 L19,11 L20,11 L20,22 L18,22 L18,24 L6,24 L6,22 L4,22 L4,11 L5,11 L5,9 L6,9 Z"/><rect x="1" y="14" width="2" height="4"/><rect x="21" y="14" width="2" height="4"/></g><rect x="5" y="11" width="14" height="11" fill="#213b47"/><g fill="#fff8e8"><rect x="6" y="12" width="12" height="9"/><rect x="7" y="25" width="2" height="2"/><rect x="15" y="25" width="2" height="2"/></g><g fill="#213b47"><rect x="8" y="15" width="2" height="2"/><rect x="14" y="15" width="2" height="2"/><rect x="10" y="19" width="4" height="1"/></g></svg>`;
}
function track(value,color=colors[state.scope],variant='primary',withRobot=false) {
  const geometry=inkStrokeGeometry(value);
  if(!geometry) return '<span class="stroke-unavailable">Not available</span>';
  const {start,end,wash,body,bristle,thickness}=geometry;
  const robot=withRobot?`<span class="robot-marker" data-robot-value="${value}" data-robot-end="${end}" style="left:${end/4}%;--robot-accent:${color}">${pixelRobot(color)}</span>`:'';
  return `<div class="ink-track ink-track-${variant}${withRobot?' has-robot':''}" aria-hidden="true">${robot}<svg class="ink-stroke" viewBox="0 0 400 32" preserveAspectRatio="none" data-stroke-value="${value}" data-stroke-end="${end}" xmlns="http://www.w3.org/2000/svg"><path class="ink-baseline" d="M4,16 H396" stroke="#bac7ca" stroke-width=".8" fill="none"/><path class="ink-grid" d="M4,11 V21 M102,13 V19 M200,13 V19 M298,13 V19 M396,11 V21" stroke="#bac7ca" stroke-width=".7" fill="none"/>${wash?`<g transform="matrix(1 0 0 ${thickness} 0 ${16*(1-thickness)})"><path class="ink-wash" d="${wash}" fill="${color}" fill-opacity=".27"/><path class="ink-body" d="${body}" fill="${color}" fill-opacity=".87"/><path class="ink-bristle" d="${bristle}" stroke="#fff" stroke-opacity=".38" stroke-width=".7" fill="none"/></g>`:''}<path class="ink-endpoint" d="M${end},5 V27" stroke="${color}" stroke-width="1.1" fill="none"/><path class="ink-origin" d="M${start},13 V19" stroke="#7a929c" stroke-width=".7"/></svg></div>`;
}
function interval(program,metric,scope=state.scope) {
  if(scope!=='acs'||!acsField(program)) return '';
  const row=acsField(program).metrics[metric];
  if(!row||row.estimate==null||row.ci_low==null||row.ci_high==null)return '';
  return `<p class="inline-ci">95% survey confidence interval: ${fmt(row.ci_low)}–${fmt(row.ci_high)}</p>`;
}
function estimateNotice(program) {
  const estimate=score(program);
  if(state.scope==='acs'||!estimate)return '';
  const notes=[];
  if(estimate.C===0)notes.push('<p data-estimate-note="zero"><b>No qualifying published task evidence.</b> This zero reflects the evidence available for the linked tasks, not proof of no AI use.</p>');
  if(estimate.supported_links===1)notes.push('<p data-estimate-note="single"><b>Based on one linked occupation.</b> Other career paths may have different exposure.</p>');
  return notes.length?`<div class="estimate-notice" aria-label="Interpreting this estimate">${notes.join('')}</div>`:'';
}
function destinationKey(program) { return state.scope==='acs'?(acsField(program)?'field/'+program.acs_field_code:null):'program/'+program.cip; }
function destinationPercent(fraction) { return fraction>0&&fraction<0.001?'&lt;0.1%':fmt(fraction*100)+'%'; }
function destinationTable(rows,acs) {
  return `<div class="scroll-table"><table class="destination-table"><thead><tr><th>Occupation</th>${acs?'<th>Observed share</th>':''}<th>Weight in score</th><th>Work-related points</th></tr></thead><tbody>${rows.map(row=>`<tr><td>${esc(row.title)}<small>${acs?'Census occupation':'SOC'} ${esc(row.code)}</small></td>${acs?`<td>${destinationPercent(row.observed_share)}</td>`:''}<td>${row.metrics?destinationPercent(row.weight):'Not included'}</td><td>${row.metrics?`<b>${fmt(row.metrics.C_work)}</b><small>Automation ${fmt(row.metrics.A)}<br>Augmentation ${fmt(row.metrics.U)}</small>`:'No supported score'}</td></tr>`).join('')}</tbody></table></div>`;
}
function destinationMarkup(program,record) {
  const acs=state.scope==='acs',part=acs?record:record[state.scope];
  if(!part||!score(program))return '<p>No supported occupational breakdown is available under this destination definition.</p>';
  const rows=part.rows,limit=state.destinationLimits.get(program.cip+':'+state.scope)??10;
  const shown=rows.slice(0,limit),remaining=rows.slice(limit);
  const explanation=acs?`<p>Observed occupations for the shared <b>${esc(acsField(program).label)}</b> degree field, using ${esc(data.metadata.acs_period_label)} ACS data. These are broader Census occupation categories, which can combine detailed SOC occupations.</p><p><b>Observed share</b> counts all employed graduates in this field. <b>Weight in score</b> counts only those with supported occupational scores, then rescales their weights to 100%. Supported occupations represent ${fmt(part.scored_share*100)}% of the field’s survey weight.</p>`:'<p>These are mapped occupational links, rather than observed employment shares. Every occupation with a usable task denominator receives equal weight. The list describes the selected crosswalk, not every possible career.</p>';
  const share=acs?'observed_share':'weight',shownShare=shown.reduce((sum,row)=>sum+row[share],0),remainingShare=remaining.reduce((sum,row)=>sum+row[share],0);
  const denominator=acs?'of survey-weighted employed graduates in this degree field':'of the score’s occupational weight';
  const summary=`<p class="destination-summary" data-destination-summary tabindex="-1" role="status" aria-live="polite">Showing ${count(shown.length)} of ${count(rows.length)} ${acs?'observed':'linked'} ${rows.length===1?'occupation':'occupations'}. The occupations shown account for ${destinationPercent(shownShare)} ${denominator}. ${remaining.length?`The remaining ${count(remaining.length)} account for ${destinationPercent(remainingShare)}.`:'No occupations remain hidden.'}</p>`;
  return explanation+`<p>${acs?'Observed occupations are ordered by observed share':'Linked occupations are ordered by contribution to work-related exposure'}. Work-related scores use exposure points; automation and augmentation include all contexts.</p>`+destinationTable(shown,acs)+summary+(remaining.length?'<button type="button" class="text-button destination-more" data-more-destinations>Show next 10 occupations</button>':'');
}
function renderDestinationPanel(program) {
  const key=destinationKey(program),root=$('#destination-list-'+program.cip.replace('.','-'));
  if(!key){root.innerHTML='<p>No eligible ACS field estimate is available for this major.</p>';return;}
  const record=delivery?delivery.destination(key):key.startsWith('field/')?window.DASHBOARD_DESTINATIONS?.acs_fields[program.acs_field_code]:window.DASHBOARD_DESTINATIONS?.programs[program.cip];
  if(record){
    root.innerHTML=destinationMarkup(program,record);
    root.querySelector('[data-more-destinations]')?.addEventListener('click',()=>{
      const pageKey=program.cip+':'+state.scope;
      state.destinationLimits.set(pageKey,(state.destinationLimits.get(pageKey)??10)+10);
      renderDestinationPanel(program);
      (root.querySelector('[data-more-destinations]')??root.querySelector('[data-destination-summary]'))?.focus({preventScroll:true});
    });
    return;
  }
  if(!delivery){root.innerHTML='<p>The occupational breakdown is unavailable.</p>';return;}
  root.innerHTML='<p>Loading occupations…</p>';
  delivery.loadDestinations(key).then(()=>{
    if(state.selected.includes(program.cip)&&state.destinationOpen.has(program.cip)&&destinationKey(program)===key)renderDestinationPanel(program);
  }).catch(()=>{
    if(destinationKey(program)!==key)return;
    root.innerHTML='<p>The occupations could not load. <button type="button" class="text-button">Try again</button></p>';
    root.querySelector('button').addEventListener('click',()=>renderDestinationPanel(program));
  });
}
function earningsMarkup(program) {
  const source=data.metadata.earnings,earnings=program.earnings;
  if(!source||!earnings)return '';
  const available=earnings.median!=null;
  return `<details class="earnings-context" aria-label="Graduate earnings context"><summary>What do graduates in this field earn?</summary><div class="earnings-content"><p class="earnings-value">${available?'$'+count(earnings.median)+'<small> per year</small>':'<span class="earnings-unavailable">Not available</span>'}</p>${available?'':'<p class="earnings-field">College Scorecard does not publish a five-year earnings estimate for this field. Estimates may be unavailable because of limited historical data or privacy and reliability requirements.</p>'}<p class="earnings-label">Median earnings ${source.years_after_completion} years after completing a bachelor’s degree</p><p class="earnings-source"><a href="${esc(source.source_url)}">College Scorecard</a> · ${source.dollar_year} dollars</p><p class="earnings-field">${earnings.field_label?`National estimate for ${esc(earnings.field_label)}, CIP ${esc(earnings.field_code)}.`:`CIP field ${esc(earnings.field_code)}.`} ${available?'Shared across related programs.':''}</p><p class="earnings-scope-note">This field earnings measure stays the same across career-destination definitions.</p><div class="earnings-population"><h5>Who is included?</h5><p>${esc(source.population)} Graduates who later completed additional credentials can be included. This is a historical field benchmark, rather than a prediction of your earnings.</p><p>Graduation cohorts: ${esc(source.graduation_cohorts)}. Earnings measured in ${esc(source.earnings_years)}, expressed in ${source.dollar_year} dollars.</p><p>The four-digit CIP field is broader than the six-digit program shown above. ${count(earnings.assigned_program_count)} reference ${earnings.assigned_program_count===1?'program uses':'programs use'} this field${available?' estimate':''}. These are separate records from the occupational exposure data.</p><p>Source: <a href="${esc(source.source_url)}">College Scorecard</a>, release ${esc(source.source_release_date)}. <a href="${esc($('.about-link').getAttribute?.('href')||'data-and-methods.html')}#earnings">Earnings methods</a>.</p></div></div></details>`;
}
function earningsComparison() {
  if(!data.metadata.earnings||state.selected.length<2)return '';
  return `<div class="scroll-table"><table class="earnings-comparison"><caption>Graduate earnings context</caption><thead><tr><th scope="col">Measure</th>${state.selected.map(cip=>`<th scope="col">${esc(programTitle(byCip[cip]))}</th>`).join('')}</tr></thead><tbody><tr><th scope="row">Median annual earnings, ${data.metadata.earnings.years_after_completion} years after completion<small>${data.metadata.earnings.dollar_year} dollars · National bachelor’s field estimate</small></th>${state.selected.map(cip=>{const e=byCip[cip].earnings;return `<td>${e?.median!=null?'$'+count(e.median):'Not available'}<small>${esc(e?.field_label||'CIP field '+(e?.field_code||''))} · CIP ${esc(e?.field_code)}${e?.median!=null?'<br>Shared field estimate':''}</small></td>`;}).join('')}</tr></tbody></table></div>`;
}
function programProfile(program,index=0) {
  const estimate=score(program),field=acsField(program);
  const shared=state.scope==='acs' ? field ? `<div class="field-notice"><b>Shared ACS field estimate</b>${esc(field.label)} (${field.code})<br>Assigned to ${field.assigned_program_count} reference ${field.assigned_program_count===1?'program':'programs'}; estimated at the degree-field level.</div>` : '<div class="field-notice"><b>No eligible ACS field estimate</b>This major has no currently supported ACS assignment.</div>' : '';
  let content='';
  if(estimate) {
    content=`<div class="score-hero"><div class="score-heading"><span class="label"><i class="metric-dot" style="background:${metricColors.C_work}" aria-hidden="true"></i>Work-related AI exposure</span><span class="scale-label">0–100</span></div><div class="score-value">${metricNumber(estimate.C_work,'C_work')}<small>exposure points</small></div>${track(estimate.C_work,metricColors.C_work,'primary',true)}<div class="track-scale"><span>0</span><span>100</span></div>${interval(program,'C_work')}${relativePositionMarkup(program)}</div><section class="mode-section"><h4>Two forms of AI use</h4><p>All contexts, using the same 0–100 point scale.</p>${[['A','Automation','AI carrying out tasks'],['U','Augmentation','Interactive assistance with tasks']].map(([metric,title,explanation])=>`<div class="mode-block"><div class="mode-row"><span><i class="metric-dot" style="background:${metricColors[metric]}" aria-hidden="true"></i>${title}</span><strong>${metricNumber(estimate[metric],metric)}<small> pts</small></strong></div><p class="mode-explanation">${explanation}</p>${track(estimate[metric],metricColors[metric],'detail',true)}${interval(program,metric)}${modeRelativePositionMarkup(program,metric)}</div>`).join('')}<p class="fine-print mode-note">Automation and augmentation add to all-context exposure, not the work-related score above. Percentiles compare each measure within its own distribution.</p></section>`;
    content+=`<details><summary>More detail about this estimate</summary>${relativePositionDetail(program)}${modeRelativePositionDetails(program)}<p>All-context total exposure: <b>${fmt(estimate.C)} points</b>, equal to automation + augmentation.</p><p>Automation share: <b>${estimate.R==null?'Undefined':fmt(estimate.R)+'%'}</b>${estimate.R==null?' because total exposure is zero.':'. This is the automation component’s share of all-context exposure, not a percentage of jobs.'}</p>${interval(program,'R')}<p>${count(program.total)} program completions (IPEDS awards).</p>${state.scope==='acs'?`<p>ACS field respondents: ${count(field.respondents)}; scored: ${count(field.scored_respondents)}. Scored survey-weight share: ${fmt(field.scored_person_weight_share*100)}%.</p>`:`<p>${estimate.supported_links} of ${estimate.link_count} occupational links have usable denominators (${fmt(estimate.occupational_link_support*100)}%). No survey confidence interval is attached to this crosswalk score.</p>`}</details>`;
  } else content='<div class="empty"><b>No supported estimate for this destination definition.</b><p>There is insufficient evidence or support for this assignment. Missing does not mean zero. Choose another career-destination definition above to inspect available estimates.</p></div>';
  return `<article class="profile" id="profile-${program.cip.replace('.','-')}" style="--scope-accent:${colors[state.scope]}" tabindex="-1" aria-label="${esc(programTitle(program))} profile"><div class="profile-top"><span class="profile-index">MAJOR ${String(index+1).padStart(2,'0')}</span><button class="remove" data-remove="${program.cip}" aria-label="Remove ${esc(programTitle(program))} from comparison">×</button><h3>${esc(programTitle(program))}</h3><p>CIP ${program.cip}</p></div>${shared}${estimateNotice(program)}${content}<details class="occupational-details" data-destinations="${program.cip}" ${state.destinationOpen.has(program.cip)?'open':''}><summary>Which occupations shape this profile?</summary><div id="destination-list-${program.cip.replace('.','-')}"></div></details>${earningsMarkup(program)}</article>`;
}
function comparisonSentence(a,b) {
  const left=score(a),right=score(b);
  if(!left||!right) return `A complete profile comparison for ${programTitle(a)} and ${programTitle(b)} is unavailable under ${scopeLabels[state.scope].toLowerCase()}. Missing values have not been replaced with another scope.`;
  if(state.scope==='acs'&&a.acs_field_code===b.acs_field_code) return `${programTitle(a)} and ${programTitle(b)} share the ACS estimate for ${acsField(a).label}. Their identical values represent one degree-field estimate.`;
  const part=(metric,label)=>{
    const difference=left[metric]-right[metric],rounded=Math.round(left[metric]*10)-Math.round(right[metric]*10);
    return Math.abs(difference)<1e-10?`the same ${label}`:rounded===0?`${label} within 0.1 point of the other estimate`:`${difference>0?'higher':'lower'} ${label}`;
  };
  return `${programTitle(a)} has ${part('A','automation exposure')} and ${part('U','augmentation exposure')} compared with ${programTitle(b)}, using ${scopeLabels[state.scope].toLowerCase()}. This is a descriptive comparison.`;
}
function renderWorkspace() {
  const hasSelection=state.selected.length>0||pendingMajors.size>0;
  $('#workspace').hidden=!hasSelection; $('#welcome').hidden=hasSelection; $('.intro').hidden=hasSelection;
  $('.finder').classList.toggle('compact',hasSelection);
  $('#search-label').textContent=hasSelection?'Find another major':'What major are you curious about?';
  $('#search').placeholder=hasSelection?'Search another major':'Search a major, e.g. psychology or computer science';
  $('#workspace-title').textContent=!state.selected.length&&pendingMajors.size?'Loading your major profiles':state.selected.length===1?'Your major profile':'Compare your majors';
  $('#active-scope-label').textContent=scopeLabels[state.scope].toLowerCase();
  $('#pattern-scope').value=state.scope;
  $('#selection-count').textContent=`${state.selected.length} of 3 majors`;
  $('#add-major').disabled=state.selected.length>=3;
  $('#add-major').textContent=state.selected.length>=3?'Three majors selected':'+ Compare another major';
  $('#profiles').style.setProperty('--columns',Math.max(1,state.selected.length));
  $('#profiles').classList.toggle('single',state.selected.length===1);
  $('#profiles').innerHTML=state.selected.map((cip,index)=>programProfile(byCip[cip],index)).join('');
  $('#profiles').querySelectorAll('[data-remove]').forEach(button=>button.addEventListener('click',()=>removeProgram(button.dataset.remove)));
  $('#comparison-summary').textContent=state.selected.length>=2?state.selected.slice(1).map(cip=>comparisonSentence(byCip[state.selected[0]],byCip[cip])).join(' '):'';
  $('#comparison-insight').hidden=state.selected.length<2;
  $('#earnings-comparison').innerHTML=earningsComparison();
  $('#profiles').querySelectorAll('[data-destinations]').forEach(details=>{
    const program=byCip[details.dataset.destinations];
    details.addEventListener('toggle',()=>{if(details.open){state.destinationOpen.add(program.cip);renderDestinationPanel(program);}else state.destinationOpen.delete(program.cip);});
    if(state.destinationOpen.has(program.cip))renderDestinationPanel(program);
  });
  const mismatch=state.linkedRelease&&state.linkedRelease!==data.metadata.release_id;
  $('#linked-release-note').hidden=!mismatch;
  $('#linked-release-note').textContent=mismatch?`This link refers to release ${state.linkedRelease}. You are viewing the current release, ${data.metadata.release_id}; values may differ.`:'';
  $('#share-profile').textContent=state.selected.length>1?'Share comparison':'Share profile';
  if(!$('#share-panel').hidden)$('#share-url').value=profileLink();
  renderDestinations();updateProfileActions();
}
function updateProfileActions() {
  const waiting=pendingMajors.size>0;
  $('#print').disabled=waiting||!state.selected.length;
  $('#share-profile').disabled=waiting||!state.selected.length;
  $('#download-comparison').disabled=waiting||!state.selected.length;
  $('#add-major').disabled=state.selected.length+pendingMajors.size>=3;
}
function setScope(scope) {
  if(!Object.hasOwn(scopeLabels,scope)) return;
  state.scope=scope; $('#pattern-scope').value=scope; tooltip.hidden=true;notice();
  renderWorkspace(); renderSearch();
  if(state.view==='patterns'&&state.pattern==='majors') renderMajors();
}
function renderDestinations() {
  $('#scope-buttons').innerHTML=['full','ba','acs'].map(scope=>`<button data-scope="${scope}" aria-pressed="${state.scope===scope}">${scopeTag(scope)}<small>${scope==='full'?'All linked, scored occupations':scope==='ba'?'Typical entry education restriction':'Young graduates, bachelor’s or higher'}</small></button>`).join('');
  $('#scope-buttons').querySelectorAll('[data-scope]').forEach(button=>button.addEventListener('click',()=>{
    const scope=button.dataset.scope;
    setScope(scope);
    $('#scope-buttons').querySelector('[data-scope="'+scope+'"]').focus({preventScroll:true});
  }));
  $('#scope-update').textContent=`${state.selected.length===1?'This major card uses':'All major cards use'} ${scopeLabels[state.scope].toLowerCase()}.`;
  $('#destination-description').textContent=scopeDescriptions[state.scope];
  const metric=$('#scope-metric').value||'C_work';
  $('#scope-comparison').innerHTML=`<table class="scope-table"><caption class="sr-only">${metricLabels[metric]} for selected majors across all three destination definitions</caption><thead><tr><th>Major</th>${['full','ba','acs'].map(scope=>`<th>${scopeTag(scope)}<small>${metric==='R'?'Percent':'Exposure points'}</small></th>`).join('')}</tr></thead><tbody>${state.selected.map(cip=>{const program=byCip[cip];return `<tr><td>${esc(programTitle(program))}</td>${['full','ba','acs'].map(scope=>{const estimate=score(program,scope),field=scope==='acs'?acsField(program):null;return `<td><strong>${estimate?(estimate[metric]==null?'Undefined':fmt(estimate[metric])+(metric==='R'?'%':'')):'N/A'}</strong>${field?`<small>${field.metrics[metric].estimate!=null&&field.metrics[metric].ci_low!=null&&field.metrics[metric].ci_high!=null?`95% survey CI ${fmt(field.metrics[metric].ci_low)}–${fmt(field.metrics[metric].ci_high)}<br>`:''}Shared field: ${esc(field.label)} (${field.code})</small>`:estimate?'':'<small>No supported estimate</small>'}</td>`;}).join('')}</tr>`;}).join('')}</tbody></table>`;
}
function showTip(text,x,y,formatted=false) {
  tooltip.classList.toggle('scatter-tooltip',formatted);
  if(formatted)tooltip.innerHTML=text;else tooltip.textContent=text;
  tooltip.hidden=false;const rect=tooltip.getBoundingClientRect();
  tooltip.style.left=`${Math.max(8,Math.min(x+12,innerWidth-rect.width-8))}px`;tooltip.style.top=`${Math.max(8,Math.min(y+12,innerHeight-rect.height-8))}px`;
}
function bindTooltips(root) {
  root.querySelectorAll('[data-tip]').forEach(element=>{
    element.addEventListener('pointerenter',event=>showTip(element.dataset.tip,event.clientX,event.clientY));
    element.addEventListener('pointermove',event=>showTip(element.dataset.tip,event.clientX,event.clientY));
    element.addEventListener('pointerleave',()=>tooltip.hidden=true);
    element.addEventListener('focus',()=>{const rect=element.getBoundingClientRect();showTip(element.dataset.tip,rect.x,rect.y);});
    element.addEventListener('blur',()=>tooltip.hidden=true);
    element.addEventListener('click',event=>{if(element.dataset.tip){event.stopPropagation();const rect=element.getBoundingClientRect();showTip(element.dataset.tip,rect.x,rect.y);}});
  });
}
function patternRows() { return matchingPrograms(state.patternQuery,state.patternField,state.minimum); }
function plotScore(program,scope=state.scope) { return delivery ? delivery.point(program.cip,scope) : score(program,scope); }
function scatterTooltip(program,estimate,scope=state.scope) {
  const fieldLabel=acsField(program)?.label??program.acs_field_label??'Corresponding degree field';
  const header=`<div class="tooltip-heading"><strong>${esc(programTitle(program))}</strong><span>CIP ${esc(program.cip)}</span></div><div class="tooltip-destination">${esc(scopeLabels[scope])}${scope==='acs'?`<b>ACS degree field: ${esc(fieldLabel)}</b><span>Related majors share this degree-field estimate.</span>`:''}</div>`;
  const share=estimate.R==null?'Not defined (total exposure is zero)':fmt(estimate.R)+'% of total exposure';
  const values=`<dl class="tooltip-metrics"><div><dt>Automation <span>(horizontal axis)</span></dt><dd>${fmt(estimate.A)} points</dd></div><div><dt>Augmentation <span>(vertical axis)</span></dt><dd>${fmt(estimate.U)} points</dd></div><div><dt>Automation share</dt><dd>${share}</dd></div></dl><p class="tooltip-context">Exposure across all use contexts</p>`;
  const zero=estimate.C===0?'<p class="tooltip-evidence">No qualifying published task evidence.</p>':'';
  return header+values+zero+`<div class="tooltip-completions"><b>Program completions: ${count(program.total)}</b><span>${scope==='acs'?'Dot size reflects program completions, not ACS respondents.':'Dot size reflects completions.'}</span></div><p class="tooltip-action">Select this dot to open the major profile.</p>`;
}
function scatterDomain() {
  const values=data.programs.map(program=>plotScore(program)).filter(Boolean).flatMap(s=>[s.A,s.U]);
  const extent=Math.max(5,Math.ceil(Math.max(0,...values)/5)*5);
  return state.scatterRange==='all'?extent:Math.min(30,extent);
}
function renderMajors() {
  if(delivery&&!delivery.chartReady(state.scope)) {
    const requestedScope=state.scope;
    $('#scatter').innerHTML='<p class="empty">Loading the chart…</p>';
    $('#scatter-range-note').textContent='';$('#scatter-show-all').hidden=true;
    $('#chart-sample').textContent='Loading chart values for '+scopeLabels[requestedScope].toLowerCase()+'.';
    $('#pattern-results').innerHTML='';$('#pattern-result-count').textContent='';$('#pattern-more').hidden=true;
    delivery.loadChart(requestedScope).then(()=>{
      if(state.scope===requestedScope&&state.view==='patterns'&&state.pattern==='majors')renderMajors();
    }).catch(()=>{
      if(state.scope!==requestedScope||state.view!=='patterns'||state.pattern!=='majors')return;
      $('#scatter').innerHTML='<p class="empty">The chart could not load. <button type="button" class="text-button">Try again</button></p>';
      $('#scatter').querySelector('button').addEventListener('click',renderMajors);
      $('#chart-sample').textContent='Chart unavailable. Major search and comparison remain available.';
    });
    return;
  }
  const rows=patternRows(),supported=rows.filter(program=>plotScore(program)),ratio=supported.filter(program=>plotScore(program).R!=null);
  const domain=scatterDomain(),visible=supported.filter(program=>{const s=plotScore(program);return s.A<=domain&&s.U<=domain;}),outside=supported.length-visible.length;
  $('#scatter-range').value=state.scatterRange;
  $('#scatter-show-all').hidden=outside===0;
  $('#scatter-range-note').textContent=`0–${domain} points on both axes. ${outside?`${count(outside)} of ${count(supported.length)} supported majors are outside this closer view; choose All estimates to include them.`:'All supported majors matching the filters are visible.'}`;
  const left=58,top=16,size=420,x=value=>left+size*value/domain,y=value=>top+size-size*value/domain;
  let svg=`<svg viewBox="0 0 520 520" role="img" aria-label="Automation and augmentation, both on a zero to ${domain} exposure-point scale. Use the major list below for keyboard selection.">`;
  const tickStep=domain<=30?5:10,ticks=Array.from({length:Math.floor(domain/tickStep)+1},(_,i)=>i*tickStep);if(ticks[ticks.length-1]!==domain)ticks.push(domain);
  for(const tick of ticks) svg+=`<path d="M${x(tick)},${top}V${y(0)} M${left},${y(tick)}H${x(domain)}" fill="none" stroke="#e1e7dd"/><text x="${x(tick)}" y="${y(0)+22}" font-size="10" text-anchor="middle">${tick}</text><text x="${left-12}" y="${y(tick)+3}" font-size="10" text-anchor="end">${tick}</text>`;
  svg+=`<path d="M${x(0)},${y(0)}L${x(domain)},${y(domain)}" stroke="#98aaa0" stroke-dasharray="5 5"/><text x="${left+size/2}" y="490" text-anchor="middle" font-size="11">Automation exposure (points)</text><text transform="translate(15 ${top+size/2}) rotate(-90)" text-anchor="middle" font-size="11">Augmentation exposure (points)</text>`;
  const maxCount=Math.max(...data.programs.map(program=>program.total));
  const points=[...visible].sort((a,b)=>Number(state.selected.includes(a.cip))-Number(state.selected.includes(b.cip)));
  for(const program of points) {
    const estimate=plotScore(program),selected=state.selected.includes(program.cip),radius=2+Math.sqrt(program.total/maxCount)*9;
    const tip=scatterTooltip(program,estimate);
    svg+=`<circle data-point="${program.cip}" data-chart-tip="${esc(tip)}" cx="${x(estimate.A)}" cy="${y(estimate.U)}" r="${radius}" fill="${colors[state.scope]}" fill-opacity="${selected?0.9:0.3}" stroke="${selected?colors[state.scope]:'#fff'}" stroke-width="${selected?2:0.5}"/>`;
  }
  $('#scatter').innerHTML=svg+'</svg>';
  $('#scatter').querySelectorAll('[data-point]').forEach(point=>{
    point.addEventListener('pointerenter',event=>showTip(point.dataset.chartTip,event.clientX,event.clientY,true));
    point.addEventListener('pointermove',event=>showTip(point.dataset.chartTip,event.clientX,event.clientY,true));
    point.addEventListener('pointerleave',()=>tooltip.hidden=true);
    point.addEventListener('click',()=>addProgram(point.dataset.point));
  });
  $('#scatter-note').textContent=state.scope==='acs'?'Related majors share ACS degree-field estimates and overlap in the plot. Identical points are not independent program estimates.':'The estimates describe associated occupational tasks. Valid zero-exposure programs appear at the origin.';
  $('#chart-sample').textContent=`${count(rows.length)} programs match the filters; ${count(supported.length)} have supported estimates and ${count(rows.length-supported.length)} do not. Supported program completions: ${count(supported.reduce((sum,program)=>sum+program.total,0))}. Automation share is defined for ${count(ratio.length)} programs / ${count(ratio.reduce((sum,program)=>sum+program.total,0))} completions.${state.scope==='acs'?` These represent ${new Set(supported.map(program=>program.acs_field_code)).size} unique ACS fields.`:''}`;
  $('#pattern-result-count').textContent=`${count(rows.length)} programs · unsupported programs remain in this lookup.`;
  $('#pattern-results').innerHTML=rows.slice(0,state.patternLimit).map(resultMarkup).join('')||'<p class="empty">No majors match these filters.</p>';
  $('#pattern-more').hidden=state.patternLimit>=rows.length;bindChoices($('#pattern-results'));
}
function symbol(scope,x,y,fill) {
  if(scope==='full') return `<circle cx="${x}" cy="${y}" r="3.5" fill="${fill}" stroke="${colors[scope]}"/>`;
  if(scope==='ba') return `<rect x="${x-3.5}" y="${y-3.5}" width="7" height="7" fill="${fill}" stroke="${colors[scope]}"/>`;
  return `<path d="M${x},${y-4.5}l4.5,4.5l-4.5,4.5l-4.5,-4.5Z" fill="${fill}" stroke="${colors[scope]}"/>`;
}
function fieldRows() { return data.broad_fields.filter(row=>row.metric===($('#field-metric').value||'C_work')).sort((a,b)=>a.order-b.order); }
function renderFields() {
  const rows=fieldRows(),metric=$('#field-metric').value||'C_work',domain=fieldDomain(metric),max=domain.max,x=value=>8+(value-domain.min)/(max-domain.min)*384;
  $('#field-legend').innerHTML=['full','ba','acs'].map(scopeTag).join('');
  const fields=rows.filter(row=>row.scope==='full');
  let html=`<table class="broad-table"><thead><tr><th>Broad field</th><th>${metricLabels[metric]}<small>${metric==='R'?'Percent':'Exposure points'}</small><div class="axis"><span>${domain.min}</span><span>${(max+domain.min)/2}</span><span>${max}</span></div></th></tr></thead><tbody>`;
  for(const field of fields) {
    let svg=`<svg viewBox="0 0 400 84" role="group" aria-label="${esc(field.field_label+' '+metricLabels[metric])}">`;
    for(const tick of [domain.min,(max+domain.min)/2,max]) svg+=`<path d="M${x(tick)},0V84" stroke="#e0e6dc"/>`;
    if(metric==='R')svg+=`<path d="M${x(50)},0V84" stroke="#9baaa4" stroke-dasharray="3 3"/>`;
    ['full','ba','acs'].forEach((scope,index)=>{
      const row=rows.find(row=>row.field===field.field&&row.scope===scope),y=16+index*25;
      if(!row||row.estimate==null) return;
      const range=scope==='acs'?`95% survey confidence interval: ${fmt(row.ci_low)}–${fmt(row.ci_high)}`:`Completion-weighted 25th–75th program percentiles: ${fmt(row.p25_points)}–${fmt(row.p75_points)}. Distribution, not a confidence interval.`;
      const tip=`${field.field_label}\n${scopeLabels[scope]} · mean ${fmt(row.estimate)} ${metric==='R'?'%':'points'}\n${range}\n${count(row.completions)} / ${count(row.reference_completions)} reference completions (${fmt(row.represented_share*100)}%).${row.low_representation?'\nHollow marker: below two-thirds represented.':''}`;
      svg+=`<g class="interval-point" tabindex="0" aria-label="${esc(tip)}" data-tip="${esc(tip)}">`;
      if(scope==='acs') svg+=`<path d="M${x(row.ci_low)},${y-4}v8 M${x(row.ci_low)},${y}H${x(row.ci_high)} M${x(row.ci_high)},${y-4}v8" fill="none" stroke="${colors[scope]}"/>`;
      else svg+=`<path d="M${x(row.p25_points)},${y}H${x(row.p75_points)}" stroke="${colors[scope]}" stroke-opacity=".28" stroke-width="7"/>${row.p25_points===row.p75_points?`<path d="M${x(row.p25_points)},${y-4}v8" stroke="${colors[scope]}"/>`:''}`;
      svg+=symbol(scope,x(row.estimate),y,row.low_representation?'#fff':colors[scope])+'</g>';
    });
    html+=`<tr><td>${esc(field.field_label)}</td><td>${svg}</svg></td></tr>`;
  }
  $('#broad-chart').innerHTML=html+'</tbody></table>';bindTooltips($('#broad-chart'));
}
function selectedGroups() {
  const set=$('#group-set').value||'gender';
  return set==='intersection'?['total','white_men','white_women','black_men','black_women','asian_men','asian_women','hispanic_men','hispanic_women']:set==='race'?['total','white','black','asian','hispanic']:['total','men','women'];
}
function groupRows() { const groups=selectedGroups(),metric=$('#group-metric').value||'C_work';return groups.map(group=>data.groups.find(row=>row.group===group&&row.metric===metric)); }
function renderGroups() {
  const rows=groupRows(),metric=$('#group-metric').value||'C_work';
  $('#group-chart').innerHTML=`<table class="group-table"><thead><tr><th>Completion group</th><th>${metricLabels[metric]}<small>${metric==='R'?'Percent':'Exposure points'} · bars use a common 0–100 scale</small></th></tr></thead><tbody>${rows.map(row=>`<tr><td>${groupNames[row.group]}</td><td>${fmt(row.mean_points)}${metric==='R'?'%':' points'}<div class="group-bar">${track(row.mean_points,metricColors[metric],'detail')}</div></td></tr>`).join('')}</tbody></table>`;
  $('#group-counts').innerHTML=rows.map(row=>`<p><b>${groupNames[row.group]}:</b> ${count(row.group_completions)} completions across ${count(row.programs)} supported programs for this metric.</p>`).join('');
}
function renderPattern() { if(state.pattern==='majors')renderMajors();else if(state.pattern==='fields')renderFields();else renderGroups(); }
function earningsExport(program) {
  const e=program.earnings,m=data.metadata.earnings;
  if(!m)return {};
  return {median_earnings_5yr:e?.median??null,earnings_cip4:e?.field_code??'',earnings_field_label:e?.field_label??'',earnings_estimate_level:'shared_national_cip4_bachelors_field',earnings_dollar_year:m.dollar_year,earnings_units:'Annual US dollars',earnings_graduation_cohorts:m.graduation_cohorts,earnings_measurement_years:m.earnings_years,earnings_source_release:m.source_release_date,earnings_scope_independent:true,earnings_source_url:m.source_url};
}
function earningsDocumentation() {
  const m=data.metadata.earnings;
  return `GRADUATE EARNINGS CONTEXT\n\nNational median annual earnings ${m.years_after_completion} years after completing a bachelor's degree.\nGraduation cohorts: ${m.graduation_cohorts}. Earnings measured in ${m.earnings_years}, expressed in ${m.dollar_year} dollars.\n${m.population}\nGraduates who subsequently completed additional credentials can be included. These historical earnings are not starting salaries or predictions of individual earnings.\n\nNative estimate: four-digit CIP field and bachelor's credential, shared across related six-digit programs. Identical earnings across destination scopes are one field estimate, repeated for convenience. Blank earnings mean no published national estimate; occupational wages are not substituted. The earnings and exposure sources are not linked records of the same graduates.\n\nSource: ${m.source_name}. (${m.source_release_date.slice(0,4)}). College Scorecard: Field of study data (${m.source_release_date} release) [Data set]. ${m.source_url}\nSource variable: ${m.variable}.\n`;
}
function exportProgram(program,scope) {
  const estimate=score(program,scope),field=scope==='acs'?acsField(program):null;
  const relativeColumns=Object.fromEntries(rankMetrics.flatMap(metric=>{
    const relative=metricRelativePosition(program,metric,scope);
    return [['_percentile_strict',relative?.percentile??null],['_rank_reference',relative?.reference??''],['_rank_reference_n',relative?.total??null],['_rank_below',relative?.below??null],['_rank_tied',relative?.tied??null],['_rank_weighting',relative?'unweighted':''],['_rank_tie_tolerance',relative?rankTieTolerance:null]].map(([suffix,value])=>[metric+suffix,value]);
  }));
  return {cip:program.cip,program:programTitle(program),broad_field:program.field,program_completions:program.total,scope,scope_label:scopeLabels[scope],estimate_level:scope==='acs'?'shared_acs_degree_field':'cip_program',supported:Boolean(estimate),...Object.fromEntries(['C_work','A','U','C','R'].map(metric=>[metric,estimate?.[metric]??null])),...relativeColumns,occupational_link_support:estimate?.occupational_link_support??null,supported_links:estimate?.supported_links??null,link_count:estimate?.link_count??null,acs_field_code:scope==='acs'?(field?.code??program.acs_field_code??''):'',acs_field_label:field?.label??'',acs_assigned_reference_programs:field?.assigned_program_count??null,...(field?Object.fromEntries(Object.entries(field.metrics).flatMap(([metric,row])=>[[metric+'_ci_low',row.ci_low],[metric+'_ci_high',row.ci_high]])):{}),units:'exposure points; R and percentile columns in percent',interval_type:field?'95% ACS survey confidence interval':'none',...earningsExport(program),snapshot:data.release};
}
function utf8Bytes(text) {
  const bytes=[];
  for(const character of text) {
    let code=character.codePointAt(0);
    if(code>=0xD800&&code<=0xDFFF)code=0xFFFD;
    if(code<0x80)bytes.push(code);
    else if(code<0x800)bytes.push(0xC0|(code>>6),0x80|(code&63));
    else if(code<0x10000)bytes.push(0xE0|(code>>12),0x80|((code>>6)&63),0x80|(code&63));
    else bytes.push(0xF0|(code>>18),0x80|((code>>12)&63),0x80|((code>>6)&63),0x80|(code&63));
  }
  return new Uint8Array(bytes);
}
function zipStore(files,isoDate) {
  const parts=[],central=[];
  let offset=0;
  const [year,month,day]=isoDate.split('-').map(Number),dosDate=((Math.max(1980,Math.min(2107,year))-1980)<<9)|(month<<5)|day;
  function checksum(bytes) {
    let crc=0xFFFFFFFF;
    for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xEDB88320:0);}
    return (crc^0xFFFFFFFF)>>>0;
  }
  for(const file of files) {
    const name=utf8Bytes(file.name),content=utf8Bytes(file.text),crc=checksum(content);
    const local=new Uint8Array(30+name.length),l=new DataView(local.buffer);
    l.setUint32(0,0x04034B50,true);l.setUint16(4,20,true);l.setUint16(6,0x800,true);l.setUint16(12,dosDate,true);
    l.setUint32(14,crc,true);l.setUint32(18,content.length,true);l.setUint32(22,content.length,true);l.setUint16(26,name.length,true);local.set(name,30);
    const header=new Uint8Array(46+name.length),c=new DataView(header.buffer);
    c.setUint32(0,0x02014B50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,0x800,true);c.setUint16(14,dosDate,true);
    c.setUint32(16,crc,true);c.setUint32(20,content.length,true);c.setUint32(24,content.length,true);c.setUint16(28,name.length,true);c.setUint32(42,offset,true);header.set(name,46);
    parts.push(local,content);central.push(header);offset+=local.length+content.length;
  }
  const centralSize=central.reduce((size,part)=>size+part.length,0),end=new Uint8Array(22),e=new DataView(end.buffer);
  e.setUint32(0,0x06054B50,true);e.setUint16(8,files.length,true);e.setUint16(10,files.length,true);e.setUint32(12,centralSize,true);e.setUint32(16,offset,true);
  const output=new Uint8Array(offset+centralSize+end.length);
  let position=0;for(const part of [...parts,...central,end]){output.set(part,position);position+=part.length;}
  return output;
}
function download(filename,rows) {
  if(!rows.length) { notice('There are no rows to download in this view.');return; }
  if(delivery&&new Set(rows.filter(row=>row.cip).map(row=>row.cip)).size>3) { notice('Select up to three majors to download comparison data.');return; }
  const columns=[...new Set(rows.flatMap(row=>Object.keys(row)))],quote=value=>'"'+String(value??'').replaceAll('"','""')+'"';
  const csv='\uFEFF'+[columns.map(quote).join(','),...rows.map(row=>columns.map(key=>quote(row[key])).join(','))].join('\r\n');
  const files=[{name:filename,text:csv},{name:'CITATION.txt',text:data.metadata.citations.text}];
  if(data.metadata.earnings&&rows.some(row=>Object.hasOwn(row,'median_earnings_5yr')))files.push({name:'EARNINGS.txt',text:earningsDocumentation()});
  const archive=zipStore(files,data.metadata.snapshot_date);
  const url=URL.createObjectURL(new Blob([archive],{type:'application/zip'})),link=document.createElement('a');link.href=url;link.download=filename.replace(/\.csv$/i,'.zip');link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function init() {
  data=window.DASHBOARD_DATA;if(!data)throw Error('Explorer data is unavailable.');
  renderReleaseMetadata();
  byCip=Object.fromEntries(data.programs.map(program=>[program.cip,program]));
  for(const metric of delivery?[]:rankMetrics) {
    for(const scope of ['full','ba']) metricReferences[metric][scope]=Object.freeze(data.programs.map(program=>score(program,scope)?.[metric]).filter(value=>value!=null&&Number.isFinite(value)));
    metricReferences[metric].acs=Object.freeze(Object.values(data.acs_fields).map(field=>field.metrics[metric].estimate).filter(value=>value!=null&&Number.isFinite(value)));
  }
  const options=[...new Set(data.programs.map(program=>program.field))].sort().map(field=>`<option>${esc(field)}</option>`).join('');
  $('#field').innerHTML+=options;$('#pattern-field').innerHTML+=options;
  $$('[data-view]').forEach(button=>button.addEventListener('click',()=>{notice();setView(button.dataset.view);}));
  $$('[data-pattern]').forEach(button=>button.addEventListener('click',()=>setPattern(button.dataset.pattern)));
  $('#search').addEventListener('input',event=>{state.query=event.target.value;state.limit=8;state.searchOpen=true;renderSearch();});
  $('#search').addEventListener('focus',()=>{if(state.query||state.field){state.searchOpen=true;renderSearch();}});
  $('#search').addEventListener('keydown',event=>{if(event.key==='ArrowDown'){const first=$('#search-results').querySelector('[data-choose]:not(:disabled)');if(first){event.preventDefault();first.focus();}}else if(event.key==='Escape'){state.searchOpen=false;renderSearch();}});
  $('#search-form').addEventListener('submit',event=>{event.preventDefault();state.query=$('#search').value;state.searchOpen=true;state.limit=8;renderSearch();});
  $('#field').addEventListener('change',event=>{state.field=event.target.value;state.limit=8;state.searchOpen=true;renderSearch();});
  $('#browse-toggle').addEventListener('click',()=>{const panel=$('#browse-panel');panel.hidden=!panel.hidden;$('#browse-toggle').setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden)$('#field').focus();});
  $('#close-results').addEventListener('click',()=>{state.searchOpen=false;renderSearch();});
  $('#more-results').addEventListener('click',()=>{state.limit+=12;renderSearch();});
  $$('[data-example]').forEach(button=>button.addEventListener('click',()=>{state.query=button.dataset.example;$('#search').value=state.query;state.field='';$('#field').value='';state.limit=8;openSearch();}));
  $('#add-major').addEventListener('click',openSearch);
  $('#scope-metric').addEventListener('change',renderDestinations);
  $('#start-over').addEventListener('click',startOver);
  $('#share-profile').addEventListener('click',shareProfiles);$('#copy-profile-link').addEventListener('click',shareProfiles);
  $('#scatter-range').addEventListener('change',event=>{state.scatterRange=event.target.value;renderMajors();});
  $('#scatter-show-all').addEventListener('click',()=>{state.scatterRange='all';renderMajors();});
  $('#print').addEventListener('click',()=>{if(pendingMajors.size){notice('Please wait for the profiles to finish loading, then try again.');return;}if(state.selected.length)window.print();});
  $('#download-comparison').addEventListener('click',()=>{if(pendingMajors.size){notice('Please wait for the profiles to finish loading, then try again.');return;}download('majors-ai-comparison.csv',state.selected.flatMap(cip=>['full','ba','acs'].map(scope=>exportProgram(byCip[cip],scope))));});
  for(const [selector,key] of [['#pattern-search','patternQuery'],['#pattern-field','patternField'],['#minimum','minimum']]) $(selector).addEventListener(selector==='#pattern-field'?'change':'input',event=>{state[key]=key==='minimum'?Math.max(0,Number(event.target.value)||0):event.target.value;state.patternLimit=8;renderMajors();});
  $('#pattern-scope').addEventListener('change',event=>setScope(event.target.value));
  $('#pattern-more').addEventListener('click',()=>{state.patternLimit+=12;renderMajors();});
  $('#field-metric').addEventListener('change',()=>{tooltip.hidden=true;renderFields();});
  $('#group-set').addEventListener('change',renderGroups);$('#group-metric').addEventListener('change',renderGroups);
  if(!delivery)$('#download-majors').addEventListener('click',()=>download('majors-ai-'+state.scope+'.csv',patternRows().map(program=>exportProgram(program,state.scope))));
  $('#download-fields').addEventListener('click',()=>download('majors-ai-broad-fields.csv',fieldRows().map(row=>({...row,range_type:row.scope==='acs'?'95% survey confidence interval':'Completion-weighted program 25th–75th percentiles',units:row.metric==='R'?'percent':'exposure points'}))));
  $('#download-groups').addEventListener('click',()=>download('majors-ai-group-patterns.csv',groupRows()));
  document.addEventListener('keydown',event=>{if(event.key==='Escape')tooltip.hidden=true;});
  document.addEventListener('click',event=>{if(!event.target.closest('[data-tip]'))tooltip.hidden=true;});
  notice();renderWorkspace();setView('find');
  window.addEventListener?.('hashchange',revealAboutAnchor);revealAboutAnchor();
  restoreProfileLink(window.location?.search??'');
}
try { init(); } catch(error) { console.error(error);notice('The explorer could not load. Please refresh the page and try again.'); }
