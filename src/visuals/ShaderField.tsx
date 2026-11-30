import { useEffect, useRef, useState, type RefObject } from 'react';

interface Props {
  bandsRef: RefObject<Float32Array>;
  levelsRef: RefObject<{ bass: number; mid: number; treble: number; beat: number }>;
  numBands: number;
  running: boolean;
}

const MAX_PARTICLES = 6000;

export function ShaderField({ bandsRef, levelsRef, numBands, running }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!running) return;
    let disposed = false;
    let teardown: (() => void) | null = null;

    void (async () => {
      try {
        const THREE = await import('three');
        if (disposed || !mountRef.current) return;
        const mount = mountRef.current;
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x070b16);
        const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
        camera.position.z = 7;

        const renderer = new THREE.WebGLRenderer({
          antialias: true,
          powerPreference: 'high-performance',
        });
        let pixelRatio = Math.min(window.devicePixelRatio || 1, 1.75);
        renderer.setPixelRatio(pixelRatio);
        renderer.setSize(mount.clientWidth || 800, mount.clientHeight || 420, false);
        renderer.domElement.className = 'shader-canvas';
        mount.appendChild(renderer.domElement);

        const positions = new Float32Array(MAX_PARTICLES * 3);
        const bandIdx = new Float32Array(MAX_PARTICLES);
        const seeds = new Float32Array(MAX_PARTICLES);
        for (let i = 0; i < MAX_PARTICLES; i++) {
          const t = Math.random() * Math.PI * 2;
          const ring = i % 3;
          const radius = 1.1 + ring * 1.15 + Math.random() * 0.5;
          positions[i * 3] = Math.cos(t) * radius;
          positions[i * 3 + 1] = (Math.random() - 0.5) * 3.4;
          positions[i * 3 + 2] = Math.sin(t) * radius;
          bandIdx[i] = Math.floor(Math.random() * numBands);
          seeds[i] = Math.random();
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('aBand', new THREE.BufferAttribute(bandIdx, 1));
        geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
        let activeParticles = MAX_PARTICLES;
        geometry.setDrawRange(0, activeParticles);

        const uniforms = {
          uTime: { value: 0 },
          uBands: { value: new Float32Array(32) },
          uBass: { value: 0 },
          uMid: { value: 0 },
          uTreble: { value: 0 },
          uBeat: { value: 0 },
          uPixelRatio: { value: pixelRatio },
        };

        const material = new THREE.ShaderMaterial({
          uniforms,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          vertexShader: `
            precision highp float;
            uniform float uTime;
            uniform float uBands[32];
            uniform float uBass;
            uniform float uMid;
            uniform float uTreble;
            uniform float uBeat;
            uniform float uPixelRatio;
            attribute float aBand;
            attribute float aSeed;
            varying float vEnergy;
            varying float vHue;

            void main() {
              float energy = 0.0;
              for (int i = 0; i < 32; i++) {
                if (i == int(aBand + 0.5)) energy = uBands[i] / 255.0;
              }
              float hue = aBand / 31.0;
              vec3 p = position;
              float swirl = uTime * (0.12 + energy * 0.65 + uBass * 0.2) + aSeed * 6.28318;
              float c = cos(swirl);
              float s = sin(swirl);
              p.xz = mat2(c, -s, s, c) * p.xz;
              p.y += sin(uTime * 1.4 + aSeed * 12.0) * (0.15 + energy * 1.0 + uTreble * 0.25);
              p *= 1.0 + energy * 0.5 + uBeat * 0.16;
              vec4 mv = modelViewMatrix * vec4(p, 1.0);
              gl_Position = projectionMatrix * mv;
              gl_PointSize = (2.0 + energy * 10.0 + uBeat * 3.0 + uMid * 2.0) * uPixelRatio * (8.0 / max(0.5, -mv.z));
              vEnergy = energy;
              vHue = hue;
            }
          `,
          fragmentShader: `
            precision highp float;
            varying float vEnergy;
            varying float vHue;

            void main() {
              vec2 uv = gl_PointCoord - 0.5;
              float d = length(uv);
              if (d > 0.5) discard;
              float glow = smoothstep(0.5, 0.0, d);
              vec3 bass = vec3(0.05, 0.85, 1.0);
              vec3 mid = vec3(0.55, 0.35, 1.0);
              vec3 treble = vec3(1.0, 0.25, 0.72);
              vec3 col = mix(bass, mid, smoothstep(0.0, 0.5, vHue));
              col = mix(col, treble, smoothstep(0.5, 1.0, vHue));
              gl_FragColor = vec4(col * (0.35 + vEnergy * 1.8), glow * (0.25 + vEnergy * 0.8));
            }
          `,
        });

        const points = new THREE.Points(geometry, material);
        scene.add(points);

        const resize = () => {
          const w = mount.clientWidth || 800;
          const h = mount.clientHeight || 420;
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h, false);
        };
        resize();
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
        observer?.observe(mount);
        window.addEventListener('resize', resize);

        let raf = 0;
        const start = performance.now();
        let frames = 0;
        let lastPerf = start;
        const bandUniform = uniforms.uBands.value as Float32Array;

        const render = () => {
          raf = requestAnimationFrame(render);
          const now = performance.now();
          uniforms.uTime.value = reduceMotion ? 0 : (now - start) / 1000;

          const bands = bandsRef.current;
          for (let i = 0; i < 32; i++) bandUniform[i] = bands[i] ?? 0;
          const levels = levelsRef.current;
          uniforms.uBass.value = (levels.bass ?? 0) / 255;
          uniforms.uMid.value = (levels.mid ?? 0) / 255;
          uniforms.uTreble.value = (levels.treble ?? 0) / 255;
          uniforms.uBeat.value = levels.beat ?? 0;

          renderer.render(scene, camera);

          frames++;
          if (now - lastPerf > 1000) {
            const fps = Math.round((frames * 1000) / (now - lastPerf));
            if (fps < 30 && activeParticles > 2000) {
              activeParticles = Math.max(2000, Math.floor(activeParticles / 1.5));
              geometry.setDrawRange(0, activeParticles);
              pixelRatio = 1.25;
              renderer.setPixelRatio(pixelRatio);
              uniforms.uPixelRatio.value = pixelRatio;
            }
            frames = 0;
            lastPerf = now;
          }
        };
        raf = requestAnimationFrame(render);

        teardown = () => {
          cancelAnimationFrame(raf);
          observer?.disconnect();
          window.removeEventListener('resize', resize);
          geometry.dispose();
          material.dispose();
          renderer.dispose();
          renderer.domElement.remove();
        };
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      disposed = true;
      teardown?.();
    };
  }, [bandsRef, levelsRef, numBands, running]);

  return (
    <div className="shader-stage">
      <div ref={mountRef} className="shader-mount" />
      {error && <div className="error">Shader unavailable: {error}</div>}
    </div>
  );
}
