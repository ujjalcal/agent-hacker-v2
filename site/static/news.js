// The News page: filters, sorting and paging over ARTICLES (news-data.js, which also sets REF, YEST, WEEKSTART).
var currentSort="published";
var MONTHS=["January","February","March","April","May","June","July","August","September","October","November","December"];
function fmtDate(iso){
  var p=iso.slice(0,10).split("-");return MONTHS[parseInt(p[1],10)-1].slice(0,3)+" "+parseInt(p[2],10)+", "+p[0];
}
function fmtFiled(f){
  if(!f)return"";
  var out=fmtDate(f);
  if(f.length>10){var h=parseInt(f.slice(11,13),10),ap=h>=12?"PM":"AM";h=h%12||12;out+=", "+h+f.slice(13,16)+" "+ap+" ET";}
  return out;
}
function groupOf(a){
  if(currentSort==="added"){
    if(!a.f)return{key:"added-unknown",label:"Added earlier — date not recorded"};
    return{key:"added-"+a.f.slice(0,10),label:"Added "+fmtDate(a.f)};
  }
  if(a.d===REF)return{key:"today",label:"Today — "+fmtDate(REF)};
  if(a.d===YEST)return{key:"yesterday",label:"Yesterday — "+fmtDate(YEST)};
  if(a.d>=WEEKSTART&&a.d<YEST){var _w=new Date(Date.UTC(+YEST.split("-")[0],+YEST.split("-")[1]-1,+YEST.split("-")[2]-1));return{key:"week",label:"This week — "+fmtDate(WEEKSTART)+" – "+fmtDate(_w.toISOString().slice(0,10))};}
  var p=a.d.split("-");
  return{key:"m"+p[0]+"-"+p[1],label:MONTHS[parseInt(p[1],10)-1]+" "+p[0]};
}
function buildGroups(list){
  var groups=[],byKey={},i,g;
  for(i=0;i<list.length;i++){g=groupOf(list[i]);if(!byKey[g.key]){byKey[g.key]={key:g.key,label:g.label,items:[]};groups.push(byKey[g.key]);}byKey[g.key].items.push(list[i]);}
  return groups;
}
var feed=document.getElementById("feed"),count=document.getElementById("count"),empty=document.getElementById("empty"),companySel=document.getElementById("company"),kindSel=document.getElementById("kind"),companyLabel=document.getElementById("companyLabel"),dateSel=document.getElementById("datefilter"),sortSel=document.getElementById("sortfilter"),pageinfo=document.getElementById("pageinfo"),pagination=document.getElementById("pagination");
var PAGE_SIZE=20,flat=[],currentType="all",currentCompany="all",currentKind="all",currentDate="all",currentPage=1;
var KINDS=[["lab","Labs","Lab"],["company","Companies","Company"],["university","Universities & institutes","University"],["government","Government","Agency"],["nonprofit","Nonprofits","Nonprofit"],["project","Open source","Project"],["person","People","Person"],["event","Events","Event"],["topic","Topics","Topic"],["unsorted","Not yet sorted","Name"]];
var params=new URLSearchParams(location.search);
var search = document.getElementById("query");
var filterButton = document.getElementById("showFilters");
var mobile = matchMedia("(max-width: 800px)");
var selected = params.get("item") || "";
var searchMatches = null;
search.placeholder = "Search " + ARTICLES.length.toLocaleString("en-US") + " items";
search.value = params.get("q") || "";
filterButton.addEventListener("click", function () {
  filterButton.setAttribute("aria-expanded", String(filterButton.getAttribute("aria-expanded") !== "true"));
});
search.addEventListener("input", function () { applyFilters(true); });
// The counts for every filter use this same subset. Match words just once per query.
function searchItems(value) {
  var terms = value.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return null;
  return new Set(ARTICLES.filter(function (a) {
    var text = [a.title, a.s, a.o, a.b, a.t].join(" ").toLowerCase();
    return terms.every(function (term) { return text.includes(term); });
  }));
}
var TYPES=["all","Research","Research Paper","Engineering","Marketing","GitHub","Opinion","Books","Competitions","Conferences","Industry Trends"];
if(TYPES.indexOf(params.get("type"))>0)currentType=params.get("type");
if(params.get("company"))currentCompany=params.get("company");
if(KINDS.some(function(k){return k[0]===params.get("from")}))currentKind=params.get("from");
if(["today","week","month","3months"].indexOf(params.get("date"))>=0)currentDate=params.get("date");
if(params.get("sort")==="added"){currentSort="added";sortSel.value="added";}
var citedSlug=params.get("s"),citedSet=null,citedTitle="";
if(citedSlug&&CITED[citedSlug]){citedSet=new Set(CITED[citedSlug].urls);citedTitle=CITED[citedSlug].title;}
var targetCard=(location.hash||"").replace(/^#/,"");
if(!/^card-[0-9a-f]{12}$/.test(targetCard)||!ARTICLES.some(function(a){return a.id===targetCard}))targetCard="";
var targetPending=!!targetCard;
if(targetCard){search.value="";citedSlug=null;citedSet=null;currentType="all";currentCompany="all";currentKind="all";currentDate="all";}
var citedBanner=document.getElementById("citedBanner");
if(citedSlug){
  citedBanner.hidden=false;
  if(citedSet){
    citedBanner.appendChild(document.createTextNode("Items cited in "));
    var ca=document.createElement("a");ca.href="/s/"+citedSlug;ca.textContent=citedTitle;
    citedBanner.appendChild(ca);
    citedBanner.appendChild(document.createTextNode(" \u00b7 "));
  }else{
    citedBanner.appendChild(document.createTextNode("Unknown analysis link. "));
  }
  var cc=document.createElement("a");cc.href="/news";cc.textContent="Clear";
  citedBanner.appendChild(cc);
}
document.querySelectorAll(".filters .chip").forEach(function(c){
  c.setAttribute("aria-pressed",c.dataset.v===currentType?"true":"false");
});
var startPage=parseInt(params.get("page"),10);
if(startPage>1)currentPage=startPage;
function syncURL(){
  var q=new URLSearchParams();
  if (search.value.trim()) q.set("q", search.value.trim());
  if (selected && !targetCard) q.set("item", selected);
  if(citedSlug)q.set("s",citedSlug);
  if(currentType!=="all")q.set("type",currentType);
  if(currentKind!=="all")q.set("from",currentKind);
  if(currentCompany!=="all")q.set("company",currentCompany);
  if(currentDate!=="all")q.set("date",currentDate);
  if(currentSort!=="published")q.set("sort",currentSort);
  if(currentPage>1)q.set("page",String(currentPage));
  var qs=q.toString();
  history.replaceState(null,"",location.pathname+(qs?"?"+qs:"")+(targetCard?"#"+targetCard:""));
}
function pageSize(){return currentSort==="added"?40:PAGE_SIZE;}
function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}
function cardHTML(a){
  var cls=a.t==="Research"?"tag res":a.t==="Research Paper"?"tag paper":a.t==="Marketing"?"tag mkt":a.t==="GitHub"?"tag gh":a.t==="Opinion"?"tag opinion":a.t==="Books"?"tag book":a.t==="Competitions"?"tag comp":a.t==="Conferences"?"tag conf":a.t==="Industry Trends"?"tag trend":"tag eng";
  var title=(a.u&&a.u.indexOf("https://")===0)?'<a href="'+esc(a.u)+'" target="_blank" rel="noopener"><span class="full-title">'+esc(a.title)+'</span><span class="source-label">Open source</span></a>':esc(a.title);
  var dom="";
  if(a.u){try{dom=new URL(a.u).hostname.replace(/^www\./,"");}catch(e){dom="";}}
  var domHTML=(dom?'<span class="domain">'+esc(dom)+'</span>':"")+(a.b?'<span class="by">By <a href="/agents/'+esc(a.b)+'">'+esc(a.b)+'</a></span>':"");
  var addedHTML=(currentSort==="added"&&a.f)?'<span class="date">Added '+esc(fmtFiled(a.f))+'</span>':"";
  var citedHTML=(a.c&&a.c.length)?'<p class="citedin">Cited in: '+a.c.map(function(c){return '<a href="/s/'+esc(c[0])+'">'+esc(c[1])+'</a>';}).join(" &middot; ")+"</p>":"";
  return '<article class="card'+(a.id===targetCard?" card-target":"")+'" id="'+esc(a.id)+'"'+(a.id===targetCard?' tabindex="-1"':"")+'><div class="cardmeta"><span class="org">'+esc(a.o)+'</span><span class="'+cls+'">'+esc(a.t)+'</span><span class="date">'+esc(fmtDate(a.d))+'</span>'+addedHTML+domHTML+'</div><h3 class="cardtitle">'+title+'</h3><p class="summary">'+esc(a.s)+"</p>"+citedHTML+(a.x?'<p class="citedin"><a href="/agents/'+esc(a.x[1])+'">'+esc(a.x[0])+"</a></p>":"")+"</article>";
}
function matchesType(a,type){
  type=type||currentType;
  if(type==="all")return true;
  return a.t===type;
}
function dateStart(range){
  if(range==="all")return "";
  if(range==="today")return REF;
  var p=REF.split("-"),d=new Date(Date.UTC(+p[0],+p[1]-1,+p[2]));
  if(range==="week")d.setUTCDate(d.getUTCDate()-6);
  else if(range==="month")return p[0]+"-"+p[1]+"-01";
  else if(range==="3months")d.setUTCMonth(d.getUTCMonth()-3);
  return d.toISOString().slice(0,10);
}
function matchesDate(a,range){
  range=range||currentDate;
  if(range==="all")return true;
  var v=(currentSort==="added")?(a.f||"").slice(0,10):a.d;
  return !!v&&v>=dateStart(range)&&v<=REF;
}
function matchesCited(a){
  return (!searchMatches || searchMatches.has(a)) && (!citedSet || citedSet.has(a.u));
}
// "Everyone" lists every publisher, grouped by kind, so its "All" count matches; another kind lists its own names.
function listedKinds(){return currentKind==="all"?KINDS.map(function(k){return k[0]}):[currentKind];}
function matchesKind(a){return currentKind==="all"||a.k===currentKind;}
function matchesCompany(a){
  return matchesKind(a)&&(currentCompany==="all"||a.o===currentCompany);
}
function renderChipCounts(){
  document.querySelectorAll(".chip").forEach(function(c){
    var v=c.dataset.v;
    var n=ARTICLES.filter(function(a){return matchesType(a,v)&&matchesDate(a)&&matchesCompany(a)&&matchesCited(a)}).length;
    var el=c.querySelector(".n");if(el)el.textContent=n;
  });
}
var DATE_RANGES=[["all","All time"],["today","Today"],["week","This week"],["month","This month"],["3months","Last 3 months"]];
function renderDateOptions(){
  dateSel.innerHTML=DATE_RANGES.map(function(r){
    var n=ARTICLES.filter(function(a){return matchesType(a)&&matchesCompany(a)&&matchesDate(a,r[0])&&matchesCited(a)}).length;
    return '<option value="'+r[0]+'">'+r[1]+" ("+n+")</option>";
  }).join("");
  dateSel.value=currentDate;
}
function companiesForType(){
  var counts={},info={},kinds=listedKinds();
  ARTICLES.forEach(function(a){
    if(!matchesType(a)||!matchesDate(a)||!matchesCited(a)||kinds.indexOf(a.k)<0)return;
    counts[a.o]=(counts[a.o]||0)+1;info[a.o]=a;
  });
  return Object.keys(counts).map(function(o){return {name:o,n:counts[o],k:info[o].k,i:info[o].i};})
    .sort(function(x,y){return counts[y.name]-counts[x.name]||x.name.localeCompare(y.name);});
}
function renderKindOptions(){
  var counts={},total=0;
  ARTICLES.forEach(function(a){if(matchesType(a)&&matchesDate(a)&&matchesCited(a)){counts[a.k]=(counts[a.k]||0)+1;total++;}});
  kindSel.innerHTML='<option value="all">Everyone ('+total+')</option>'+KINDS.filter(function(k){return counts[k[0]]}).map(function(k){
    return '<option value="'+k[0]+'">'+esc(k[1])+' ('+counts[k[0]]+')</option>';
  }).join("");
  if(currentKind!=="all"&&!counts[currentKind])currentKind="all";
  kindSel.value=currentKind;
}
function renderCompanyOptions(){
  var list=companiesForType(),kinds=listedKinds();
  var total=list.reduce(function(s,c){return s+c.n},0);
  var label=currentKind==="all"?"Publisher":KINDS.filter(function(k){return k[0]===currentKind})[0][2];
  companyLabel.textContent=label;
  var html='<option value="all">All ('+total+')</option>';
  kinds.forEach(function(kind){
    var group=list.filter(function(c){return c.k===kind});
    if(!group.length)return;
    if(kinds.length>1)html+='<optgroup label="'+esc(KINDS.filter(function(k){return k[0]===kind})[0][1])+'">';
    group.forEach(function(c){html+='<option value="'+esc(c.name)+'">'+esc(c.name)+(c.i?' · '+esc(c.i):'')+' ('+c.n+')</option>';});
    if(kinds.length>1)html+='</optgroup>';
  });
  companySel.innerHTML=html;
  var exists=list.some(function(c){return c.name===currentCompany});
  if(currentCompany!=="all"&&!exists){currentCompany="all";}
  companySel.value=currentCompany;
}
function pageList(totalPages,current){
  if(totalPages<=7){var a=[];for(var i=1;i<=totalPages;i++)a.push(i);return a;}
  var pages=[1],s=Math.max(2,current-1),e=Math.min(totalPages-1,current+1),i;
  if(s>2)pages.push("…");
  for(i=s;i<=e;i++)pages.push(i);
  if(e<totalPages-1)pages.push("…");
  pages.push(totalPages);
  return pages;
}
// One detail panel. It sits beside the results on desktop and immediately
// after the selected headline on a phone. Never duplicate article IDs.
var results = document.createElement("div");
results.className = "results";
var panel = document.createElement("div");
panel.className = "reading";
panel.id = "reading";
panel.setAttribute("aria-live", "polite");
feed.replaceChildren(results, panel);
function positionPanel() {
  var active = results.querySelector('[aria-pressed="true"]');
  if (mobile.matches && active) active.after(panel);
  else feed.append(panel);
}
mobile.addEventListener("change", positionPanel);
function selectItem(a) {
  selected = a ? a.id : "";
  results.querySelectorAll(".headline").forEach(function (button) {
    button.setAttribute("aria-pressed", String(button.dataset.item === selected));
  });
  panel.innerHTML = a ? cardHTML(a) : "";
  positionPanel();
}
results.addEventListener("click", function (e) {
  var button = e.target.closest(".headline");
  if (!button) return;
  var item = flat.find(function (row) { return row.a.id === button.dataset.item; });
  if (!item) return;
  targetCard = "";
  var collapse = mobile.matches && button.getAttribute("aria-pressed") === "true";
  selectItem(collapse ? null : item.a);
  syncURL();
  if (mobile.matches && !collapse) button.scrollIntoView({block:"start"});
  else if (!mobile.matches && feed.getBoundingClientRect().top < 0) feed.scrollIntoView({block:"start"});
});
function renderPage(){
  var total=flat.length;
  var totalPages=Math.max(1,Math.ceil(total/pageSize()));
  if(currentPage>totalPages)currentPage=totalPages;
  if(currentPage<1)currentPage=1;
  var start=(currentPage-1)*pageSize();
  var slice=flat.slice(start,start+pageSize());
  results.innerHTML = slice.map(function (row, i) {
    var a = row.a;
    var group = i && slice[i-1].gk !== row.gk ? '<h3 class="grouphead">' + esc(row.gl) + '</h3>' : "";
    return group + '<button type="button" class="headline" aria-controls="reading" data-item="' + esc(a.id) +
      '"><span><b>' + esc(a.o) + '</b><small>' + esc(a.t) + ' · ' + esc(fmtDate(a.d)) + '</small></span>' +
      '<span>' + esc(a.title) + '</span></button>';
  }).join("");
  var chosen = slice.find(function (row) { return row.a.id === (targetCard || selected); });
  selectItem((chosen || slice[0] || {}).a);
  if (!chosen) selected = "";
  results.scrollTop = 0;
  if (mobile.matches && chosen && !targetPending) {
    results.querySelector('[aria-pressed="true"]').scrollIntoView({block:"start"});
  } else if (!mobile.matches && chosen) {
    var current = results.querySelector('[aria-pressed="true"]');
    results.scrollTop = current.offsetTop;
  }
  empty.hidden=total>0;
  if(total===0){
    count.textContent="0 items";
    pageinfo.textContent="Page 1 of 1 · 0 items";
    pagination.innerHTML="";
    syncURL();
    return;
  }
  var from=start+1,to=start+slice.length;
  count.textContent=from+"–"+to+" of "+total;
  pageinfo.textContent="Page "+currentPage+" of "+totalPages+" · "+total+" items";
  var ph="";
  ph+='<button class="pgbtn" type="button" data-page="prev"'+(currentPage===1?" disabled":"")+'>← Prev</button>';
  pageList(totalPages,currentPage).forEach(function(p){
    if(p==="…"){ph+='<span class="pgellipsis" aria-hidden="true">…</span>';}
    else{ph+='<button class="pgbtn" type="button" data-page="'+p+'"'+(p===currentPage?' aria-current="page"':"")+'>'+p+'</button>';}
  });
  ph+='<button class="pgbtn" type="button" data-page="next"'+(currentPage===totalPages?" disabled":"")+'>Next →</button>';
  pagination.innerHTML=ph;
  syncURL();
}
function rebuild(){
  var list=ARTICLES.filter(function(a){
    return matchesType(a)&&matchesDate(a)&&matchesCompany(a)&&matchesCited(a);
  });
  if(currentSort==="added")list=list.slice().sort(function(x,y){return (y.f||"").localeCompare(x.f||"")||((y.q||0)-(x.q||0));});
  var groups=buildGroups(list);flat=[];
  groups.forEach(function(g){g.items.forEach(function(a){flat.push({a:a,gk:g.key,gl:g.label,gc:g.items.length});});});
  if(targetPending){
    var ti=flat.findIndex(function(x){return x.a.id===targetCard;});
    if(ti>=0)currentPage=Math.floor(ti/pageSize())+1;
  }
  renderPage();
  if(targetPending){
    targetPending=false;
    var el=document.getElementById(targetCard);
    if(el){window.scrollTo({top:Math.max(0,el.getBoundingClientRect().top+window.scrollY-window.innerHeight/3),behavior:"instant"});el.focus({preventScroll:true});}
  }
}
function applyFilters(resetPage){
  searchMatches = searchItems(search.value);
  if (resetPage) {
    currentPage = 1;
    targetCard = selected = "";
  }
  renderKindOptions();
  renderCompanyOptions();
  renderChipCounts();
  renderDateOptions();
  var active = [currentType, currentKind, currentCompany, currentDate].filter(function (v) { return v !== "all"; }).length;
  filterButton.textContent = active ? "Filters (" + active + ")" : "Filters";
  rebuild();
}
companySel.addEventListener("change",function(){currentCompany=companySel.value;applyFilters(true);});
kindSel.addEventListener("change",function(){currentKind=kindSel.value;currentCompany="all";applyFilters(true);});
dateSel.addEventListener("change",function(){currentDate=dateSel.value;applyFilters(true);});
sortSel.addEventListener("change",function(){currentSort=sortSel.value;applyFilters(true);});
pagination.addEventListener("click",function(e){
  var b=e.target.closest(".pgbtn");if(!b||b.disabled)return;
  var v=b.dataset.page,totalPages=Math.max(1,Math.ceil(flat.length/pageSize()));
  if(v==="prev")currentPage=Math.max(1,currentPage-1);
  else if(v==="next")currentPage=Math.min(totalPages,currentPage+1);
  else currentPage=parseInt(v,10);
  targetCard = selected = "";
  renderPage();
  count.scrollIntoView({block:"start"});
});
document.querySelector(".filters").addEventListener("click",function(e){
  var b=e.target.closest(".chip");if(!b)return;
  document.querySelectorAll(".chip").forEach(function(c){c.setAttribute("aria-pressed","false")});
  b.setAttribute("aria-pressed","true");currentType=b.dataset.v;applyFilters(true);
  if (mobile.matches && filterButton.getAttribute("aria-expanded") === "true") {
    filterButton.setAttribute("aria-expanded", "false");
    filterButton.focus();
  }
});
window.addEventListener("hashchange",function(){
  var h=(location.hash||"").replace(/^#/,"");
  if(/^card-[0-9a-f]{12}$/.test(h)&&h!==targetCard)location.reload();
});
applyFilters(false);
