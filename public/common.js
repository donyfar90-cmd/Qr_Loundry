const $=s=>document.querySelector(s),rp=n=>'Rp'+Number(n).toLocaleString('id-ID'),esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const img=(u,c='')=>u?`<img class="${c}" src="${esc(u)}" alt="">`:'';
const api=(u,b)=>fetch('/api/'+u,{method:b?'POST':'GET',headers:{'content-type':'application/json',authorization:'Bearer '+(localStorage.tk||'')},body:b&&JSON.stringify(b)}).then(r=>r.json());
const card=(p,btn)=>`<div class="p">${p.img?img(p.img):'<div class="no"></div>'}<span>${esc(p.name)}</span><b>${rp(p.price)}</b><small>Stok ${p.stock}</small>${btn}</div>`;
function theme(c){document.documentElement.style.setProperty('--c',c.color);document.title=c.name;$('#nm').textContent=c.name;$('#lg').innerHTML=img(c.logo)}
