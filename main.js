// Bullseye PWA v2e: resilient auto-cal, 2+ marker hull, robust params, debounce loss, transient red detection
let cvReady=false, video, overlay, proc, ctx, pctx, running=false, countdownEl;
let H=null, lastHTime=0, warpSize={w:900,h:1200}, detector=null, detectorParams=null, arucoDict=null;
let shotsFired=0,totalScore=0,gameShots=10,lastHitTs=0;
let soundOn=true, audioCtx=null, calibTimer=null, lossStreak=0;
let prevMask=null;

const BULLSEYE={center:[450,600], rings:[120,220,320,420], points:[10,9,8,7,6]};

function onOpenCvReady(){
  cv['onRuntimeInitialized']=()=>{
    try{
      if (cv.aruco_Dictionary) {
        arucoDict=new cv.aruco_Dictionary(cv.aruco_DICT_4X4_50);
        detectorParams=new cv.aruco_DetectorParameters();
        detectorParams.cornerRefinementMethod = cv.aruco_CORNER_REFINE_SUBPIX;
        detectorParams.adaptiveThreshWinSizeMin = 3;
        detectorParams.adaptiveThreshWinSizeMax = 23;
        detectorParams.adaptiveThreshWinSizeStep = 10;
        detectorParams.minDistanceToBorder = 1;
        detectorParams.minMarkerPerimeterRate = 0.02;
        detectorParams.maxMarkerPerimeterRate = 4.0;
        detector=new cv.aruco_Detector(arucoDict, detectorParams);
      }
    }catch(e){ console.warn('Aruco not available', e); }
    cvReady=true; setTimeout(()=>document.getElementById('splash').style.display='none',200);
  };
}
function onOpenCvFail(){ document.getElementById('splash').querySelector('.tip').textContent='OpenCV failed to load. Reload?'; }

function $(q){return document.querySelector(q);}

function init(){
  video=$('#video'); overlay=$('#overlay'); proc=$('#proc');
  ctx=overlay.getContext('2d'); pctx=proc.getContext('2d');
  countdownEl=$('#countdown');
  $('#settingsBtn').onclick=()=>$('#drawer').classList.add('open');
  $('#closeDrawer').onclick=()=>$('#drawer').classList.remove('open');
  $('#soundToggle').onchange=(e)=>{soundOn=e.target.checked;};
  $('#themeToggle').onchange=(e)=>document.body.classList.toggle('dark', e.target.checked);
  $('#resetScores').onclick=()=>{localStorage.removeItem('laser_scores'); alert('Scores reset');};
  $('#gameSelect').onchange=(e)=>gameShots=parseInt(e.target.value,10);
  $('#startBtn').onclick=startFlow;
  $('#calibBtn').onclick=()=>{ startCalibration(true); };
}
window.addEventListener('DOMContentLoaded', init);
window.addEventListener('beforeunload', ()=>{
  localStorage.setItem('laser_prefs', JSON.stringify({dark:document.body.classList.contains('dark'), sound:soundOn}));
});

async function startFlow(){
  if (!cvReady){ alert('Vision engine loading…'); return; }
  if (running) return;
  try{ audioCtx = audioCtx || new (window.AudioContext||window.webkitAudioContext)(); await audioCtx.resume(); }catch(e){}
  try{
    const constraints = { video:{facingMode:'environment', width:{ideal:1280}, height:{ideal:720}, frameRate:{ideal:60,max:60}}, audio:false };
    const stream=await navigator.mediaDevices.getUserMedia(constraints);
    video.srcObject=stream; await video.play();
    overlay.width=video.videoWidth; overlay.height=video.videoHeight;
  }catch(e){ alert('Camera permission/constraints failed.'); return; }
  startCalibration(true);
  await countdown(10);
  shotsFired=0; totalScore=0; updateStats();
  running=true; frameLoop();
}

// Resilient continuous auto-calibration (never fully stops, just keeps trying)
function startCalibration(reset=false){
  const status=$('#status');
  if (calibTimer) return;
  calibTimer = setInterval(()=>{
    pctx.drawImage(video,0,0,proc.width,proc.height);
    const src=cv.imread(proc);
    const res=detectMarkersAndHomography(src, video.videoWidth/proc.width, video.videoHeight/proc.height);
    src.delete();
    status.textContent = `markers: ${res.count}${H? ' | calibrated' : ' | seeking'}`;
    if (res.H){
      if (H) H.delete(); H=res.H; lastHTime=performance.now(); lossStreak=0;
    }
  }, 50);
}

// Equalize + tolerant homography from hull of all detected corners (>=2 markers)
function detectMarkersAndHomography(src, sx=1, sy=1){
  let count=0;
  if (!detector) return {H:null, count:0};
  const gray=new cv.Mat(); cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0); cv.equalizeHist(gray, gray);
  const corners=new cv.MatVector(); const ids=new cv.Mat();
  try{
    detector.detectMarkers(gray, corners, ids);
    count=corners.size();
    if (count<2) return {H:null, count};
    const pts=[];
    for (let i=0;i<corners.size();i++){
      const m=corners.get(i);
      for (let k=0;k<4;k++){ pts.push({x:m.data32F[k*2]*sx, y:m.data32F[k*2+1]*sy}); }
      m.delete();
    }
    const hull=convexHull(pts);
    if (hull.length<4) return {H:null, count};
    const sum=p=>p.x+p.y, dif=p=>p.x-p.y;
    const tl=hull.reduce((a,b)=>sum(a)<sum(b)?a:b);
    const br=hull.reduce((a,b)=>sum(a)>(b.x+b.y)?a:b);
    const tr=hull.reduce((a,b)=>dif(a)<dif(b)?a:b);
    const bl=hull.reduce((a,b)=>dif(a)>dif(b)?a:b);
    const srcTri=cv.matFromArray(4,1,cv.CV_32FC2,[tl.x,tl.y, tr.x,tr.y, br.x,br.y, bl.x,bl.y]);
    const dstTri=cv.matFromArray(4,1,cv.CV_32FC2,[0,0, warpSize.w,0, warpSize.w,warpSize.h, 0,warpSize.h]);
    const HH=cv.getPerspectiveTransform(srcTri, dstTri);
    srcTri.delete(); dstTri.delete();
    return {H:HH, count};
  } finally { gray.delete(); corners.delete(); ids.delete(); }
}

// Convex hull (Jarvis march)
function orientation(p,q,r){ return (q.y-p.y)*(r.x-q.x) - (q.x-p.x)*(r.y-q.y); }
function convexHull(pts){
  let l=0; for (let i=1;i<pts.length;i++) if (pts[i].x<pts[l].x) l=i;
  const hull=[]; let p=l, q;
  do{ hull.push(pts[p]); q=(p+1)%pts.length; for (let r=0;r<pts.length;r++){ if (orientation(pts[p], pts[r], pts[q])<0) q=r; } p=q; }while(p!=l && hull.length<64);
  return hull;
}

// Main loop with debounced "Lost calibration"
function frameLoop(){
  if (!running) return;
  const rAF = video.requestVideoFrameCallback || window.requestAnimationFrame;
  rAF.call(video, ()=>{
    ctx.drawImage(video,0,0,overlay.width,overlay.height);
    pctx.drawImage(video,0,0,proc.width,proc.height);
    const now=performance.now();
    if (!H || (now-lastHTime)>1000){ lossStreak++; if (lossStreak>30){ $('#status').textContent='Lost calibration'; } } else { lossStreak=0; }
    const src=cv.imread(proc);
    const hit = detectTransientRed(src);
    src.delete();
    if (hit && H){
      const scaleX=overlay.width/proc.width, scaleY=overlay.height/proc.height;
      const visPt={x:hit.x*scaleX, y:hit.y*scaleY};
      const sp=cv.matFromArray(1,1,cv.CV_32FC2,[visPt.x, visPt.y]);
      const dp=cv.perspectiveTransform(sp, H);
      const a=dp.data32F; const ptW={x:a[0], y:a[1]};
      sp.delete(); dp.delete();
      if (now - lastHitTs > 120){
        lastHitTs=now;
        const score=scoreBullseye(ptW);
        shotsFired++; totalScore+=score; updateStats(score);
        drawHit(visPt, score); playSteel();
        if (shotsFired>=gameShots){ running=false; setTimeout(()=>alert(`Done! Total=${totalScore}  Avg=${(totalScore/gameShots).toFixed(1)}`), 60); }
      }
    }
    frameLoop();
  });
}

function scoreBullseye(ptW){
  const [cx,cy]=BULLSEYE.center;
  const rings=BULLSEYE.rings, pts=BULLSEYE.points;
  const d=Math.hypot(ptW.x-cx, ptW.y-cy);
  for (let i=0;i<rings.length;i++){ if (d<=rings[i]) return pts[i]; }
  return pts[pts.length-1];
}

// Transient red detector: HSV red ∧ (R−G) ∧ temporal spike
function detectTransientRed(src){
  const debug = document.getElementById('debugToggle')?.checked;
  const rgb=new cv.Mat(); const hsv=new cv.Mat();
  cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB, 0);
  cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV, 0);
  const m1=new cv.Mat(), m2=new cv.Mat(), maskRed=new cv.Mat();
  const lowS=120, lowV=180;
  cv.inRange(hsv, new cv.Mat(hsv.rows,hsv.cols,hsv.type(), [0,lowS,lowV,0]), new cv.Mat(hsv.rows,hsv.cols,hsv.type(), [10,255,255,0]), m1);
  cv.inRange(hsv, new cv.Mat(hsv.rows,hsv.cols,hsv.type(), [160,lowS,lowV,0]), new cv.Mat(hsv.rows,hsv.cols,hsv.type(), [179,255,255,0]), m2);
  cv.add(m1,m2,maskRed);
  const ch=new cv.MatVector(); cv.split(rgb, ch);
  const R=ch.get(0), G=ch.get(1);
  const diff=new cv.Mat(); cv.subtract(R,G,diff);
  const maskRG=new cv.Mat(); cv.threshold(diff, maskRG, 40, 255, cv.THRESH_BINARY);
  const combined=new cv.Mat(); cv.bitwise_and(maskRed, maskRG, combined);
  const k=cv.Mat.ones(3,3,cv.CV_8U); cv.morphologyEx(combined, combined, cv.MORPH_OPEN, k);
  let pt=null;
  const sens = parseInt(document.getElementById('sens').value,10);
  const minArea = parseInt(document.getElementById('minArea').value,10);
  if (prevMask){
    const pos=new cv.Mat(); cv.subtract(combined, prevMask, pos);
    let contours=new cv.MatVector(), hierarchy=new cv.Mat();
    cv.findContours(pos, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let bestArea=0;
    for (let i=0;i<contours.size();i++){
      const c=contours.get(i); const a=cv.contourArea(c);
      if (a>minArea && a>sens && a>bestArea){
        const m=cv.moments(c); if (m.m00!==0) pt={x:Math.round(m.m10/m.m00), y:Math.round(m.m01/m.m00)};
        bestArea=a;
      }
    }
    if (debug){
      const vis=new cv.Mat(); cv.cvtColor(pos, vis, cv.COLOR_GRAY2RGBA, 0);
      const smallW=160, smallH=Math.round(pos.rows*(160/pos.cols));
      const dsize=new cv.Size(smallW, smallH);
      const small=new cv.Mat(); cv.resize(vis, small, dsize, 0,0, cv.INTER_NEAREST);
      const imgData=new ImageData(new Uint8ClampedArray(small.data), smallW, smallH);
      ctx.putImageData(imgData, 8, 8);
      vis.delete(); small.delete();
    }
    pos.delete(); contours.delete(); hierarchy.delete();
  }
  if (prevMask) prevMask.delete();
  prevMask=combined.clone();
  rgb.delete(); hsv.delete(); m1.delete(); m2.delete(); maskRed.delete(); diff.delete(); maskRG.delete(); combined.delete(); k.delete(); R.delete(); G.delete(); ch.delete();
  return pt;
}

function drawHit(pt, score){
  ctx.save();
  ctx.strokeStyle='#00ff73'; ctx.lineWidth=3; ctx.fillStyle='#00ff7366';
  ctx.beginPath(); ctx.arc(pt.x, pt.y, 18, 0, Math.PI*2); ctx.fill(); ctx.stroke();
  ctx.fillStyle='#fff'; ctx.font='bold 20px system-ui'; ctx.textAlign='center';
  ctx.fillText('+'+score, pt.x, pt.y-26); ctx.restore();
}

// Sounds
function playBeep(){
  if (!soundOn) return;
  if (audioCtx){ audioCtx.resume().catch(()=>{}); }
  try{
    const ctx=audioCtx || new (window.AudioContext||window.webkitAudioContext)();
    const o=ctx.createOscillator(), g=ctx.createGain();
    o.type='sine'; o.frequency.value=880;
    g.gain.setValueAtTime(0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(0.5, ctx.currentTime+0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime+0.12);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime+0.14);
    audioCtx=ctx;
  }catch(e){ document.getElementById('beepAudio').play().catch(()=>{}); }
}
function playSteel(){
  if (!soundOn) return;
  if (audioCtx){ audioCtx.resume().catch(()=>{}); }
  try{
    const ctx=audioCtx || new (window.AudioContext||window.webkitAudioContext)();
    const o1=ctx.createOscillator(), o2=ctx.createOscillator(), g=ctx.createGain();
    o1.type='sine'; o2.type='sine'; o1.frequency.value=1400; o2.frequency.value=2200;
    const end=ctx.currentTime+0.2;
    g.gain.setValueAtTime(0.7, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    o1.connect(g); o2.connect(g); g.connect(ctx.destination);
    o1.start(); o2.start(); o1.stop(end); o2.stop(end);
    audioCtx=ctx;
  }catch(e){ document.getElementById('steelAudio').play().catch(()=>{}); }
}

function sTo(ms){return new Promise(r=>setTimeout(r,ms));}
async function countdown(n){
  countdownEl.classList.remove('hidden');
  for (let i=n;i>0;i--){ countdownEl.textContent=String(i); playBeep(); await sTo(1000); }
  countdownEl.textContent='GO!'; playBeep(); await sTo(500); countdownEl.classList.add('hidden');
}
function updateStats(last=null){
  $('#lastScore').textContent = last!==null? last : '—';
  $('#shotsFired').textContent = shotsFired;
  $('#totalScore').textContent = totalScore;
  $('#avgScore').textContent = shotsFired? (totalScore/shotsFired).toFixed(1) : 0;
}
