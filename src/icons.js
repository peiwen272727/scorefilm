const paths={
book:'<path d="M12 6v15c-2-2-6-3-10-2V4c4-1 8 0 10 2Zm0 0c2-2 6-3 10-2v15c-4-1-8 0-10 2"/>',
github:'<path d="M12 .7A11.55 11.55 0 0 0 8.35 23.2c.58.1.79-.25.79-.56v-2.16c-3.2.69-3.88-1.38-3.88-1.38-.53-1.33-1.29-1.69-1.29-1.69-1.04-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.11-.75.41-1.26.74-1.55-2.55-.29-5.24-1.28-5.24-5.71 0-1.25.45-2.29 1.19-3.09-.11-.29-.51-1.46.11-3.05 0 0 .97-.31 3.18 1.18a10.87 10.87 0 0 1 5.78 0c2.21-1.49 3.18-1.18 3.18-1.18.62 1.59.22 2.76.11 3.05.74.8 1.19 1.84 1.19 3.09 0 4.44-2.69 5.41-5.26 5.7.43.36.79 1.06.79 2.14v3.2c0 .31.21.67.8.56A11.55 11.55 0 0 0 12 .7Z"/>',
external:'<path d="M6 18 18 6M6 6h12v12"/>',
upload:'<path d="M12 15V3m-5 5 5-5 5 5M3 14v5q0 2 2 2h14q2 0 2-2v-5"/>',
download:'<path d="M12 3v12m-5-5 5 5 5-5M3 15v4q0 2 2 2h14q2 0 2-2v-4"/>',
sheet:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M13 16v-5l3 1"/><ellipse cx="11" cy="16.5" rx="2" ry="1.5"/>',
film:'<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M10 9v6l5-3z"/>',
voices:'<path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/>',
close:'<path d="m6 6 12 12M6 18 18 6"/>',
plus:'<path d="M12 4v16M4 12h16"/>',
info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.2"/>',
play:'<path d="M6 4a1 1 0 0 1 1.5-1l13 8a1.2 1.2 0 0 1 0 2l-13 8A1 1 0 0 1 6 20Z"/>',
shield:'<path d="M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8.5 12l2 2 5-5"/>',
settings:'<path d="M3 6h3m5 0h10M3 12h10m5 0h3M3 18h4m5 0h9"/><circle cx="8.5" cy="6" r="2.3"/><circle cx="15.5" cy="12" r="2.3"/><circle cx="9.5" cy="18" r="2.3"/>',
spark:'<path d="M10 4C9 10 8 11 2 12c6 1 7 2 8 8 1-6 2-7 8-8-6-1-7-2-8-8ZM19 2v6m-3-3h6m-3 11v5m-2.5-2.5h5"/>',
ok:'<circle cx="12" cy="12" r="9.5"/><path d="m7.5 12 3 3 6-6"/>'
}
export function icons(){
  for(const el of document.querySelectorAll('[data-i]'))el.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+paths[el.dataset.i]+'</svg>'
  for(let i=0;i<104;i++){
    const bar=document.createElement('b')
    bar.style.height=(4+Math.abs(Math.sin(i*16.77)*Math.cos(i/7.6)*Math.sin(i/18.5))*39)+'px'
    document.querySelector('#wave').append(bar)
  }
}
