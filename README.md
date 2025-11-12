# Laser Timer PWA — Bullseye v2e
**What’s new**
- Resilient auto-calibration that keeps running; accepts **2+ markers** (convex hull) and debounces loss.
- Larger processing canvas (640×360) for better ArUco reliability.
- Strong transient red detector (HSV red ∧ (R−G) ∧ temporal spike) with Sensitivity + Min Area sliders.
- Audio beeps + steel ping (WebAudio with WAV fallback).

**Use**
1) Press **START** (unlocks audio).  
2) Show 4 corner markers (IDs 10–13). Status shows `markers: N | calibrated` when locked.  
3) 10‑sec countdown (beeps) → flick short laser pulses.  
4) If misses, lower **Sensitivity** (10–14) or **Min Area** (10–14).