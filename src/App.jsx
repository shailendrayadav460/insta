import { useState, useRef, useCallback } from "react";

// ── LZW Encoder ───────────────────────────────────────────────────────────────
function lzwEncode(pixels, len, minCode, out, outPos) {
  const clearCode = 1 << minCode, eofCode = clearCode + 1;
  let codeSize = minCode + 1, maxCode = clearCode + 2;
  const table = {};
  let bits = 0, cur = 0, buf = [];
  function emit(code) {
    cur |= (code << bits); bits += codeSize;
    while (bits >= 8) { buf.push(cur & 0xFF); cur >>= 8; bits -= 8; }
    if (buf.length >= 255) { out[outPos++] = 255; for (let i = 0; i < 255; i++) out[outPos++] = buf[i]; buf = buf.slice(255); }
  }
  function flush() {
    if (bits > 0) buf.push(cur & 0xFF);
    while (buf.length > 0) { const s = Math.min(255, buf.length); out[outPos++] = s; for (let i = 0; i < s; i++) out[outPos++] = buf[i]; buf = buf.slice(s); }
  }
  emit(clearCode);
  let str = pixels[0];
  for (let i = 1; i < len; i++) {
    const c = pixels[i], key = str + "," + c;
    if (table[key] !== undefined) { str = table[key]; }
    else {
      emit(str);
      if (maxCode < 4096) { table[key] = maxCode++; if (maxCode > (1 << codeSize) && codeSize < 12) codeSize++; }
      else { emit(clearCode); Object.keys(table).forEach(k => delete table[k]); codeSize = minCode + 1; maxCode = clearCode + 2; }
      str = c;
    }
  }
  emit(str); emit(eofCode); flush();
  return outPos;
}

function nextPow2(n) { let p = 1; while (p < n) p <<= 1; return p; }

function quantize(rgba, pixels, maxColors) {
  const colorMap = {};
  for (let i = 0; i < pixels; i++) {
    const r = rgba[i*4]>>2, g = rgba[i*4+1]>>2, b = rgba[i*4+2]>>2;
    const key = (r<<12)|(g<<6)|b;
    colorMap[key] = (colorMap[key]||0) + 1;
  }
  const topColors = Object.keys(colorMap).sort((a,b)=>colorMap[b]-colorMap[a]).slice(0, maxColors);
  const palSize = nextPow2(Math.max(topColors.length, 2));
  const palette = new Uint8Array(palSize * 3);
  const palMap = {};
  for (let i = 0; i < topColors.length; i++) {
    const k = parseInt(topColors[i]);
    const r=(k>>12)&63, g=(k>>6)&63, b=k&63;
    palette[i*3]=(r<<2)|(r>>4); palette[i*3+1]=(g<<2)|(g>>4); palette[i*3+2]=(b<<2)|(b>>4);
    palMap[k] = i;
  }
  const indexed = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const r=rgba[i*4]>>2, g=rgba[i*4+1]>>2, b=rgba[i*4+2]>>2;
    const key=(r<<12)|(g<<6)|b;
    if (palMap[key]!==undefined) { indexed[i]=palMap[key]; }
    else {
      let best=0, bestD=Infinity;
      const pr=rgba[i*4], pg=rgba[i*4+1], pb=rgba[i*4+2];
      for (let j=0; j<topColors.length; j++) {
        const d=(palette[j*3]-pr)**2+(palette[j*3+1]-pg)**2+(palette[j*3+2]-pb)**2;
        if (d<bestD) { bestD=d; best=j; }
      }
      indexed[i] = best;
    }
  }
  return { palette, indexed };
}

function encodeGif(framesData, w, h, delayMs, loop) {
  const delay = Math.round(delayMs / 10);
  const bufSize = framesData.length * (w * h * 5 + 2048) + 2048;
  const buf = new Uint8Array(bufSize);
  let p = 0;
  const w16 = v => { buf[p++]=v&0xFF; buf[p++]=(v>>8)&0xFF; };
  [0x47,0x49,0x46,0x38,0x39,0x61].forEach(b=>buf[p++]=b);
  w16(w); w16(h); buf[p++]=0x80; buf[p++]=0; buf[p++]=0;
  buf[p++]=0; buf[p++]=0; buf[p++]=0; buf[p++]=255; buf[p++]=255; buf[p++]=255;
  // Netscape loop extension
  buf[p++]=0x21; buf[p++]=0xFF; buf[p++]=11;
  [78,69,84,83,67,65,80,69,50,46,48].forEach(b=>buf[p++]=b);
  buf[p++]=3; buf[p++]=1; w16(loop); buf[p++]=0;

  for (let fi=0; fi<framesData.length; fi++) {
    const { palette, indexed } = quantize(framesData[fi].data, w*h, 256);
    const palEntries = palette.length/3;
    let palBits=0; while((1<<(palBits+1))<palEntries) palBits++;
    buf[p++]=0x21; buf[p++]=0xF9; buf[p++]=4; buf[p++]=2; w16(delay); buf[p++]=0; buf[p++]=0;
    buf[p++]=0x2C; w16(0); w16(0); w16(w); w16(h); buf[p++]=0x80|palBits;
    for (let i=0; i<(1<<(palBits+1))*3; i++) buf[p++] = i<palette.length ? palette[i] : 0;
    const minCode = Math.max(2, palBits+1);
    buf[p++]=minCode;
    p = lzwEncode(indexed, w*h, minCode, buf, p);
    buf[p++]=0;
  }
  buf[p++]=0x3B;
  return buf.slice(0, p);
}

// Convert Uint8Array → base64 data URL
function uint8ToDataUrl(bytes) {
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return "data:image/gif;base64," + btoa(binary);
}

const tick = () => new Promise(r => setTimeout(r, 0));

// ── Main App ──────────────────────────────────────────────────────────────────
export default function GifMaker() {
  const [frames, setFrames] = useState([]);
  const [delay, setDelay] = useState(200);
  const [gifW, setGifW] = useState(400);
  const [gifH, setGifH] = useState(300);
  const [loop, setLoop] = useState(0);
  const [text, setText] = useState("");
  const [tColor, setTColor] = useState("#ffffff");
  const [fontSize, setFontSize] = useState(24);
  const [status, setStatus] = useState("");
  const [gifDataUrl, setGifDataUrl] = useState(null);
  const [gifSizeKB, setGifSizeKB] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [drag, setDrag] = useState(false);

  const loadFiles = useCallback((fileList) => {
    const files = Array.from(fileList).filter(f => f.type.startsWith("image/"));
    if (!files.length) return;
    files.forEach(f => {
      const r = new FileReader();
      r.onload = e => {
        const img = new Image();
        img.onload = () => setFrames(prev => [...prev, { dataUrl: e.target.result, img, id: Date.now() + Math.random() }]);
        img.src = e.target.result;
      };
      r.readAsDataURL(f);
    });
  }, []);

  const generate = async () => {
    if (!frames.length) return;
    setGenerating(true);
    setGifDataUrl(null);
    setStatus("Frames draw ho rahe hain...");
    await tick();

    const canvas = document.createElement("canvas");
    canvas.width = gifW; canvas.height = gifH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const framesData = [];

    for (let i = 0; i < frames.length; i++) {
      ctx.clearRect(0, 0, gifW, gifH);
      ctx.drawImage(frames[i].img, 0, 0, gifW, gifH);
      if (text.trim()) {
        ctx.font = `bold ${fontSize}px sans-serif`;
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.shadowColor = "rgba(0,0,0,0.7)"; ctx.shadowBlur = 6;
        ctx.fillStyle = tColor;
        ctx.fillText(text.trim(), gifW / 2, gifH - 10);
        ctx.shadowBlur = 0;
      }
      framesData.push(ctx.getImageData(0, 0, gifW, gifH));
      setStatus(`Frame ${i+1}/${frames.length} ready...`);
      await tick();
    }

    setStatus("GIF encode ho raha hai...");
    await tick();

    try {
      const gifBytes = encodeGif(framesData, gifW, gifH, delay, loop);
      const dataUrl = uint8ToDataUrl(gifBytes);
      setGifDataUrl(dataUrl);
      setGifSizeKB((gifBytes.length / 1024).toFixed(1));
      setStatus("");
    } catch(e) {
      setStatus("❌ Error: " + e.message);
    }
    setGenerating(false);
  };

  const downloadGif = () => {
    if (!gifDataUrl) return;
    const a = document.createElement("a");
    a.href = gifDataUrl;
    a.download = "mera-gif.gif";
    a.style.display = "none";
    document.body.appendChild(a);
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    setTimeout(() => document.body.removeChild(a), 1000);
  };

  return (
    <div style={{ fontFamily: "system-ui,sans-serif", background: "linear-gradient(135deg,#f0f4ff,#faf5ff)", minHeight: "100vh", padding: "1.5rem 1rem" }}>
      <div style={{ maxWidth: 760, margin: "0 auto" }}>

        {/* Header */}
        <div style={{ textAlign: "center", marginBottom: "1.8rem" }}>
          <div style={{ display:"inline-block", background:"rgba(79,70,229,0.1)", color:"#4f46e5", border:"1px solid rgba(79,70,229,0.2)", borderRadius:20, padding:"4px 16px", fontSize:11, fontWeight:700, letterSpacing:"0.1em", textTransform:"uppercase", marginBottom:8 }}>
            ⚡ Instant GIF Maker
          </div>
          <h1 style={{ fontSize:"clamp(1.8rem,5vw,2.8rem)", fontWeight:800, color:"#1e1b4b", margin:"0 0 4px" }}>
            GIF <span style={{ color:"#4f46e5" }}>Generator</span>
          </h1>
          <p style={{ color:"#6b7280", fontSize:13 }}>Images upload karo → GIF banao → Screen pe dekho → Download karo</p>
        </div>

        {/* Step 1: Upload */}
        <Sec num="1" title="Images Upload Karo (Har image = 1 frame)">
          <div
            onClick={() => document.getElementById("gif-fi").click()}
            onDragOver={e=>{e.preventDefault();setDrag(true);}}
            onDragLeave={()=>setDrag(false)}
            onDrop={e=>{e.preventDefault();setDrag(false);loadFiles(e.dataTransfer.files);}}
            style={{ border:`2.5px dashed ${drag?"#4f46e5":"#c7d2fe"}`, borderRadius:14, padding:"1.8rem", textAlign:"center", cursor:"pointer", background:drag?"rgba(79,70,229,0.04)":"#f5f7ff", transition:"all 0.2s" }}
          >
            <div style={{ fontSize:38, marginBottom:8 }}>🖼️</div>
            <strong style={{ color:"#1e1b4b", fontSize:14 }}>Click karo ya images drag karo</strong>
            <p style={{ color:"#9ca3af", fontSize:12, marginTop:4 }}>PNG, JPG, WEBP — Multiple images ek saath select karo</p>
            <input id="gif-fi" type="file" accept="image/*" multiple style={{ display:"none" }} onChange={e=>{loadFiles(e.target.files);e.target.value="";}} />
          </div>

          {frames.length > 0 ? (
            <div style={{ display:"flex", flexWrap:"wrap", gap:8, marginTop:12 }}>
              {frames.map((f,i) => (
                <div key={f.id} style={{ position:"relative", borderRadius:10, overflow:"hidden", border:"2px solid #e0e7ff" }}>
                  <img src={f.dataUrl} style={{ width:76, height:76, objectFit:"cover", display:"block" }} />
                  <span style={{ position:"absolute", bottom:2, left:3, background:"rgba(0,0,0,0.55)", color:"#fff", fontSize:9, padding:"1px 4px", borderRadius:3 }}>#{i+1}</span>
                  <button onClick={()=>setFrames(p=>p.filter(x=>x.id!==f.id))} style={{ position:"absolute", top:2, right:2, background:"rgba(239,68,68,0.85)", color:"#fff", border:"none", borderRadius:"50%", width:20, height:20, fontSize:10, cursor:"pointer", fontWeight:700 }}>✕</button>
                </div>
              ))}
              <button onClick={()=>{setFrames([]);setGifDataUrl(null);}} style={{ padding:"0 12px", height:76, borderRadius:10, border:"1.5px dashed #fca5a5", background:"#fff5f5", color:"#ef4444", fontSize:12, cursor:"pointer", fontWeight:600 }}>🗑️ Saaf Karo</button>
            </div>
          ) : (
            <p style={{ color:"#9ca3af", fontSize:13, textAlign:"center", marginTop:10 }}>Abhi koi frame nahi ☝️</p>
          )}
        </Sec>

        {/* Step 2: Settings */}
        <Sec num="2" title="Settings">
          <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))", gap:10, marginBottom:12 }}>
            <Slider label="Frame Speed" val={delay} min={50} max={1000} step={25} unit="ms" set={setDelay} />
            <Slider label="Width" val={gifW} min={100} max={700} step={50} unit="px" set={setGifW} />
            <Slider label="Height" val={gifH} min={100} max={600} step={50} unit="px" set={setGifH} />
            <div style={{ background:"#f8faff", border:"1px solid #e0e7ff", borderRadius:12, padding:"0.75rem" }}>
              <div style={{ fontSize:11, color:"#9ca3af", textTransform:"uppercase", letterSpacing:"0.07em", marginBottom:6 }}>Loop</div>
              <select value={loop} onChange={e=>setLoop(+e.target.value)} style={{ width:"100%", background:"#fff", border:"1px solid #e0e7ff", borderRadius:8, padding:"6px 8px", fontSize:13, color:"#1e1b4b", outline:"none" }}>
                <option value={0}>Hamesha loop</option>
                <option value={1}>Sirf ek baar</option>
              </select>
            </div>
          </div>
          <div style={{ borderTop:"1px solid #e0e7ff", paddingTop:12 }}>
            <div style={{ fontSize:13, fontWeight:700, color:"#4f46e5", marginBottom:8 }}>✍️ Text Overlay (Optional)</div>
            <div style={{ display:"flex", gap:8, flexWrap:"wrap", alignItems:"center" }}>
              <input type="text" value={text} onChange={e=>setText(e.target.value)} placeholder="Koi text likho jaise: Hello 👋" style={{ flex:"1 1 160px", background:"#f8faff", border:"1px solid #e0e7ff", borderRadius:10, padding:"8px 12px", fontSize:13, color:"#1e1b4b", outline:"none", fontFamily:"inherit" }} />
              <input type="color" value={tColor} onChange={e=>setTColor(e.target.value)} style={{ width:42, height:38, border:"1px solid #e0e7ff", borderRadius:8, padding:2, cursor:"pointer" }} />
              <Slider label="Font" val={fontSize} min={12} max={60} step={1} unit="px" set={setFontSize} />
            </div>
          </div>
        </Sec>

        {/* Step 3: Generate & Preview */}
        <Sec num="3" title="GIF Banao aur Dekho">
          <button
            onClick={generate}
            disabled={generating || frames.length===0}
            style={{ width:"100%", padding:14, border:"none", borderRadius:12, background:generating||frames.length===0?"#c7d2fe":"linear-gradient(135deg,#4f46e5,#6366f1)", color:"#fff", fontSize:16, fontWeight:800, cursor:generating||frames.length===0?"not-allowed":"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:8 }}
          >
            {generating
              ? <><Spin/> {status}</>
              : "⚡ GIF Banao aur Dikhao"}
          </button>

          {/* ✅ GIF PREVIEW + DOWNLOAD */}
          {gifDataUrl && (
            <div style={{ marginTop:20, background:"#f8faff", border:"2px solid #c7d2fe", borderRadius:18, padding:"1.4rem", textAlign:"center" }}>
              <div style={{ fontSize:16, fontWeight:800, color:"#10b981", marginBottom:12 }}>🎉 Aapka GIF Ready Hai!</div>

              {/* GIF displayed live on screen */}
              <div style={{ background:"#fff", borderRadius:14, padding:10, display:"inline-block", border:"1.5px solid #e0e7ff", boxShadow:"0 4px 20px rgba(79,70,229,0.1)", marginBottom:10 }}>
                <img
                  src={gifDataUrl}
                  alt="Generated Animated GIF"
                  style={{ maxWidth:"100%", maxHeight:340, borderRadius:10, display:"block" }}
                />
              </div>

              <div style={{ color:"#9ca3af", fontSize:12, marginBottom:14 }}>
                📦 {gifSizeKB} KB &nbsp;•&nbsp; {gifW}×{gifH}px &nbsp;•&nbsp; {frames.length} frames &nbsp;•&nbsp; {delay}ms delay
              </div>

              {/* Download - anchor tag with download attr (most reliable) */}
              <a
                href={gifDataUrl}
                download="mera-gif.gif"
                style={{ background:"linear-gradient(135deg,#10b981,#059669)", color:"#fff", textDecoration:"none", padding:"13px 36px", borderRadius:12, fontWeight:800, fontSize:15, cursor:"pointer", boxShadow:"0 4px 16px rgba(16,185,129,0.35)", display:"inline-flex", alignItems:"center", gap:8 }}
              >
                ⬇️ GIF Download Karo
              </a>
            </div>
          )}
        </Sec>

      </div>
    </div>
  );
}

function Sec({ num, title, children }) {
  return (
    <div style={{ background:"#fff", border:"1px solid #e0e7ff", borderRadius:20, padding:"1.4rem", boxShadow:"0 4px 24px rgba(79,70,229,0.07)", marginBottom:"1.2rem" }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:14 }}>
        <span style={{ background:"#4f46e5", color:"#fff", width:26, height:26, borderRadius:"50%", display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, fontWeight:700, flexShrink:0 }}>{num}</span>
        <span style={{ fontWeight:700, fontSize:15, color:"#4f46e5" }}>{title}</span>
      </div>
      {children}
    </div>
  );
}

function Slider({ label, val, min, max, step, unit, set }) {
  return (
    <div style={{ background:"#f8faff", border:"1px solid #e0e7ff", borderRadius:12, padding:"0.75rem" }}>
      <div style={{ display:"flex", justifyContent:"space-between", fontSize:11, color:"#9ca3af", textTransform:"uppercase", letterSpacing:"0.07em", marginBottom:6 }}>
        <span>{label}</span><span style={{ color:"#4f46e5", fontWeight:700 }}>{val}{unit}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={val} onChange={e=>set(+e.target.value)} style={{ width:"100%", accentColor:"#4f46e5" }} />
    </div>
  );
}

function Spin() {
  return <span style={{ width:16, height:16, border:"2.5px solid rgba(255,255,255,0.3)", borderTopColor:"#fff", borderRadius:"50%", display:"inline-block", animation:"spin 0.7s linear infinite" }} />;
}