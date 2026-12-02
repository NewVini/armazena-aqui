/**
 * Palco 3D do painel da plataforma (three.js puro, carregado só nesta tela).
 * Três cenas no mesmo mundo; a câmera voa entre elas. Textos são HTML projetado (nítidos e selecionáveis).
 * Pausa sozinho fora da tela ou com a aba escondida; respeita "reduzir movimento".
 */
import {
  AmbientLight, BufferGeometry, BoxGeometry, CanvasTexture, Color, DirectionalLight, ExtrudeGeometry, Float32BufferAttribute, FogExp2, Group, IcosahedronGeometry, LineBasicMaterial, LineLoop,
  Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, MeshBasicMaterial, PointLight, Points, PointsMaterial, Raycaster, Scene, Shape, SphereGeometry, SRGBColorSpace, Vector2, Vector3, WebGLRenderer, GridHelper, AdditiveBlending,
} from 'three';

export type SceneId = 'barras' | 'anel' | 'lojas';
export interface Bar { label: string; value: number; text: string }
export interface Slice { id: string; label: string; value: number; color: string }
export interface Star { id: string; name: string; value: number; color: string; detail: string }
export interface Hover { x: number; y: number; title: string; text: string }

interface Item { mesh: Mesh<BufferGeometry, MeshStandardMaterial>; title: string; text: string; id?: string; base: Color }
interface Tag { el: HTMLElement; pos: Vector3; scene: SceneId; dy: number }

const STAGE = 0x12141a;
const CENTER: Record<SceneId, Vector3> = { barras: new Vector3(0, 0, 0), anel: new Vector3(70, 0, 0), lojas: new Vector3(140, 0, 0) };
const VIEW: Record<SceneId, { dist: number; el: number; az: number; y: number }> = {
  barras: { dist: 23, el: 0.36, az: -0.32, y: 2.6 },
  anel: { dist: 17, el: 0.62, az: 0.25, y: 0.8 },
  lojas: { dist: 21, el: 0.5, az: 0.5, y: 0.6 },
};
const ease = (t: number) => 1 - Math.pow(1 - t, 4);
const back = (t: number) => { const c = 1.4; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
const p0 = new Vector3();
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

export class Show3D {
  scene: SceneId = 'barras';
  private world = new Scene();
  private cam = new PerspectiveCamera(42, 1, 0.1, 400);
  private gl: WebGLRenderer;
  private groups: Record<SceneId, Group> = { barras: new Group(), anel: new Group(), lojas: new Group() };
  private bars: Array<{ item: Item; h: number; from: number; delay: number }> = [];
  private slices: Array<{ item: Item; mid: number; delay: number; lift: number }> = [];
  private stars: Array<{ item: Item; r: number; a: number; y: number; size: number; speed: number; delay: number }> = [];
  private core: Mesh;
  private dust: Points;
  private tags: Tag[] = [];
  private labels: HTMLElement;
  private t0 = performance.now();
  private enter: Record<SceneId, number> = { barras: 0, anel: -1, lojas: -1 };
  private fly = { from: new Vector3(), to: new Vector3(), v0: { ...VIEW.barras }, v1: { ...VIEW.barras }, start: -10, dur: 1.6 };
  private drag = { on: false, x: 0, y: 0, az: 0, el: 0, moved: 0 };
  private mouse = new Vector2(9, 9);
  private par = new Vector2();
  private hot: Item | null = null;
  private ray = new Raycaster();
  private raf = 0;
  private visible = true;
  private off: Array<() => void> = [];
  private brand: string;

  constructor(private box: HTMLElement, private o: { reduced: boolean; brand: string; onHover: (h: Hover | null) => void; onPick: (id: string) => void }) {
    this.brand = o.brand;
    this.gl = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.gl.outputColorSpace = SRGBColorSpace;
    this.gl.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.gl.domElement.setAttribute('aria-hidden', 'true');
    box.append(this.gl.domElement);
    this.labels = document.createElement('div');
    this.labels.className = 'p3-labels';
    this.labels.setAttribute('aria-hidden', 'true');
    box.append(this.labels);

    this.world.background = new Color(STAGE);
    this.world.fog = new FogExp2(STAGE, 0.016);
    this.world.add(new AmbientLight(0xffffff, 1.5));
    const key = new DirectionalLight(0xffffff, 2.4);
    key.position.set(40, 60, 50);
    this.world.add(key);
    for (const id of Object.keys(CENTER) as SceneId[]) {
      const g = this.groups[id];
      g.position.copy(CENTER[id]);
      this.world.add(g);
      const grid = new GridHelper(60, 40, 0x3a4150, 0x232833);
      (grid.material as LineBasicMaterial).transparent = true;
      (grid.material as LineBasicMaterial).opacity = 0.55;
      grid.position.copy(CENTER[id]).setY(-0.02);
      if (id === 'barras') this.world.add(grid);
      this.world.add(this.glow(CENTER[id], id === 'barras' ? 30 : 24));
    }
    const lamp = new PointLight(new Color(this.brand), 90, 26);
    lamp.position.copy(CENTER.lojas);
    this.world.add(lamp);
    this.core = new Mesh(new IcosahedronGeometry(1.25, 1), new MeshStandardMaterial({ color: this.brand, emissive: this.brand, emissiveIntensity: 0.55, flatShading: true, roughness: 0.35 }));
    this.groups.lojas.add(this.core);
    for (const r of [4, 6.5, 9]) this.groups.lojas.add(this.ring(r));
    const n = 700;
    const p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) p.set([Math.random() * 220 - 40, Math.random() * 26 - 2, Math.random() * 38 - 48], i * 3);
    const dg = new BufferGeometry();
    dg.setAttribute('position', new Float32BufferAttribute(p, 3));
    this.dust = new Points(dg, new PointsMaterial({ color: 0x9aa4b8, size: 0.07, transparent: true, opacity: 0.6, depthWrite: false }));
    this.world.add(this.dust);

    const el = this.gl.domElement;
    const on = <K extends keyof HTMLElementEventMap>(k: K, f: (e: HTMLElementEventMap[K]) => void) => {
      el.addEventListener(k, f);
      this.off.push(() => el.removeEventListener(k, f));
    };
    on('pointerdown', (e) => { this.drag = { ...this.drag, on: true, x: e.clientX, y: e.clientY, moved: 0 }; el.setPointerCapture(e.pointerId); });
    on('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      if (!this.drag.on) return;
      const dx = e.clientX - this.drag.x;
      const dy = e.clientY - this.drag.y;
      this.drag.moved += Math.abs(dx) + Math.abs(dy);
      this.drag.az -= dx * 0.006;
      if (e.pointerType !== 'touch') this.drag.el = clamp(this.drag.el + dy * 0.004, -0.3, 0.6);
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
    });
    on('pointerup', () => { if (this.drag.moved < 6 && this.hot?.id) this.o.onPick(this.hot.id); this.drag.on = false; });
    on('pointercancel', () => { this.drag.on = false; });
    on('pointerleave', () => { this.mouse.set(9, 9); this.setHot(null); });
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(box);
    const io = new IntersectionObserver(([e]) => { this.visible = !!e?.isIntersecting; this.loop(); });
    io.observe(box);
    const vis = () => this.loop();
    document.addEventListener('visibilitychange', vis);
    this.off.push(() => ro.disconnect(), () => io.disconnect(), () => document.removeEventListener('visibilitychange', vis));
    this.fly.to.copy(CENTER.barras);
    this.fly.from.copy(CENTER.barras);
    // Abertura: a câmera desce de longe até a primeira cena.
    if (!o.reduced) this.fly.v0 = { dist: 60, el: 1.1, az: -1.6, y: 2 };
    this.fly.start = this.now();
    this.fly.dur = o.reduced ? 0.01 : 2.6;
    this.resize();
    this.loop();
  }

  private now = () => (performance.now() - this.t0) / 1000;

  private glow(at: Vector3, size: number) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d')!;
    const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, this.brand);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 128);
    const m = new Mesh(new PlaneGeometry(size, size), new MeshBasicMaterial({ map: new CanvasTexture(c), transparent: true, opacity: 0.2, blending: AdditiveBlending, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.position.copy(at).setY(-0.05);
    return m;
  }
  private ring(r: number) {
    const g = new BufferGeometry().setFromPoints(Array.from({ length: 96 }, (_, i) => new Vector3(Math.cos((i / 96) * Math.PI * 2) * r, 0, Math.sin((i / 96) * Math.PI * 2) * r)));
    return new LineLoop(g, new LineBasicMaterial({ color: 0x3a4150, transparent: true, opacity: 0.8 }));
  }
  private clear(scene: SceneId, items: Item[]) {
    for (const i of items) {
      this.groups[scene].remove(i.mesh);
      i.mesh.geometry.dispose();
      i.mesh.material.dispose();
      if (this.hot === i) this.setHot(null);
    }
    this.tags = this.tags.filter((t) => (t.scene === scene ? (t.el.remove(), false) : true));
  }
  private tag(scene: SceneId, text: string, pos: Vector3, cls = '', dy = 0) {
    const el = document.createElement('span');
    el.className = `p3-tag ${cls}`;
    el.textContent = text;
    this.labels.append(el);
    this.tags.push({ el, pos, scene, dy });
  }
  private item(scene: SceneId, geo: BufferGeometry, color: string, title: string, text: string, id?: string): Item {
    const mat = new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.3, roughness: 0.38, metalness: 0.12 });
    const mesh = new Mesh(geo, mat);
    this.groups[scene].add(mesh);
    const it = { mesh, title, text, id, base: new Color(color) };
    mesh.userData.item = it;
    return it;
  }

  /** Barras por mês. Altura proporcional ao valor, sempre a partir do zero. */
  setBars(data: Bar[], animate: boolean) {
    const prev = this.bars.map((b) => b.item.mesh.scale.y);
    this.clear('barras', this.bars.map((b) => b.item));
    const max = Math.max(...data.map((d) => d.value), 0);
    const gap = Math.min(1.55, 17 / Math.max(1, data.length));
    const w = gap * 0.6;
    const peak = data.reduce((m, d, i) => (d.value > (data[m]?.value ?? -1) ? i : m), 0);
    this.bars = data.map((d, i) => {
      const geo = new BoxGeometry(w, 1, w);
      geo.translate(0, 0.5, 0);
      const it = this.item('barras', geo, this.brand, d.label, d.text);
      const x = (i - (data.length - 1) / 2) * gap;
      it.mesh.position.set(x, 0, 0);
      const h = max > 0 ? Math.max(0.04, (d.value / max) * 7) : 0.04;
      if (data.length <= 12 || i % 2 === 1) this.tag('barras', d.label, new Vector3(x, -0.35, w), 'm');
      if (d.value > 0 && (i === peak || i === data.length - 1)) this.tag('barras', d.text, new Vector3(x, h + 0.55, 0), 'v');
      return { item: it, h, from: animate ? 0.02 : (prev[i] ?? 0.02), delay: i * 0.06 };
    });
    if (animate) this.enter.barras = this.now();
  }

  /** Anel por situação: o ângulo é a participação; a espessura é igual para todos. */
  setRing(data: Slice[]) {
    this.clear('anel', this.slices.map((s) => s.item));
    const total = data.reduce((n, d) => n + d.value, 0);
    let a = Math.PI / 2;
    this.slices = data
      .filter((d) => d.value > 0)
      .map((d, i, arr) => {
        const span = (d.value / total) * Math.PI * 2;
        const pad = arr.length > 1 ? Math.min(0.035, span * 0.2) : 0;
        const s = new Shape();
        s.absarc(0, 0, 4.6, a - pad, a - span + pad, true);
        s.absarc(0, 0, 2.9, a - span + pad, a - pad, false);
        const geo = new ExtrudeGeometry(s, { depth: 1.1, bevelEnabled: true, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 3, curveSegments: 48 });
        geo.rotateX(-Math.PI / 2);
        const mid = a - span / 2;
        const it = this.item('anel', geo, d.color, d.label, `${d.value} ${d.value === 1 ? 'loja' : 'lojas'} (${Math.round((d.value / total) * 100)}%)`, undefined);
        this.tag('anel', `${d.label}: ${d.value}`, new Vector3(Math.cos(mid) * 6.1, Math.sin(mid) < -0.2 ? -0.9 : 1.2, -Math.sin(mid) * 6.1), 'v');
        a -= span;
        return { item: it, mid, delay: i * 0.14, lift: 0 };
      });
    this.tag('anel', String(total), new Vector3(0, 1.1, 0), 'big');
    this.tag('anel', total === 1 ? 'loja' : 'lojas', new Vector3(0, 0.1, 0), 'm');
  }

  /** Cada loja é uma esfera; o volume da esfera acompanha o valor comprado. */
  setStars(data: Star[]) {
    this.clear('lojas', this.stars.map((s) => s.item));
    const max = Math.max(1, ...data.map((d) => d.value));
    this.stars = data.map((d, i) => {
      const size = 0.2 + 0.85 * Math.cbrt(d.value / max);
      const it = this.item('lojas', new SphereGeometry(size, 28, 20), d.color, d.name, d.detail, d.id);
      const r = 3 + Math.sqrt(i + 0.6) * 1.35;
      const st = { item: it, r: Math.min(r, 14), a: i * 2.39996, y: Math.sin(i * 1.7) * 0.9, size, speed: 0.1 / Math.sqrt(1 + i * 0.12), delay: Math.min(i * 0.05, 1.4) };
      if (i < 5) this.tag('lojas', d.name, it.mesh.position, 'v', size + 0.5);
      return st;
    });
  }

  go(id: SceneId) {
    if (id === this.scene) return;
    const t = this.now();
    this.fly = { from: this.target(t), to: CENTER[id].clone(), v0: this.view(t), v1: { ...VIEW[id] }, start: t, dur: this.o.reduced ? 0.01 : 1.8 };
    this.drag.az = 0;
    this.drag.el = 0;
    this.scene = id;
    this.enter[id] = t + (this.o.reduced ? 0 : 0.7);
    this.setHot(null);
    this.loop();
  }

  private target(t: number) {
    return this.fly.from.clone().lerp(this.fly.to, ease(clamp((t - this.fly.start) / this.fly.dur)));
  }
  private view(t: number) {
    const k = ease(clamp((t - this.fly.start) / this.fly.dur));
    const { v0, v1 } = this.fly;
    const m = (a: number, b: number) => a + (b - a) * k;
    return { dist: m(v0.dist, v1.dist), el: m(v0.el, v1.el), az: m(v0.az, v1.az), y: m(v0.y, v1.y) };
  }

  private setHot(i: Item | null) {
    if (this.hot === i) return;
    if (this.hot) this.hot.mesh.material.emissiveIntensity = 0.3;
    this.hot = i;
    if (i) i.mesh.material.emissiveIntensity = 0.75;
    this.gl.domElement.style.cursor = i?.id ? 'pointer' : 'grab';
    if (!i) this.o.onHover(null);
  }

  private resize() {
    const w = Math.max(1, this.box.clientWidth);
    const h = Math.max(1, this.box.clientHeight);
    this.gl.setSize(w, h);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
    this.loop();
  }

  private loop = () => {
    cancelAnimationFrame(this.raf);
    if (!this.visible || document.hidden) return;
    this.raf = requestAnimationFrame(this.frame);
  };

  private frame = () => {
    const t = this.now();
    const still = this.o.reduced;
    const prog = (s: SceneId, delay: number, dur: number) => (still ? 1 : this.enter[s] < 0 ? 0 : clamp((t - this.enter[s] - delay) / dur));
    for (const b of this.bars) {
      const k = prog('barras', b.delay, 0.9);
      b.item.mesh.scale.y = Math.max(0.02, b.from + (b.h - b.from) * (b.h > 0.1 ? back(k) : k));
    }
    for (const s of this.slices) {
      const k = prog('anel', s.delay, 0.9);
      s.lift += ((this.hot === s.item ? 0.5 : 0) - s.lift) * 0.15;
      const out = s.lift * 0.6;
      s.item.mesh.scale.setScalar(Math.max(0.001, back(k)));
      s.item.mesh.position.set(Math.cos(s.mid) * out, (1 - ease(k)) * 6 + s.lift * 0.6, -Math.sin(s.mid) * out);
    }
    for (const s of this.stars) {
      const k = prog('lojas', s.delay, 1.1);
      const a = s.a + (still ? 0 : t * s.speed);
      const r = s.r * (0.15 + 0.85 * ease(k));
      s.item.mesh.position.set(Math.cos(a) * r, s.y + (still ? 0 : Math.sin(t * 0.7 + s.a) * 0.12), Math.sin(a) * r);
      s.item.mesh.scale.setScalar(Math.max(0.001, back(k) * (this.hot === s.item ? 1.18 : 1)));
    }
    if (!still) {
      this.core.rotation.y = t * 0.35;
      this.core.rotation.x = Math.sin(t * 0.5) * 0.2;
      this.dust.position.y = Math.sin(t * 0.15) * 0.8;
    }
    const aspect = this.cam.aspect;
    const v = this.view(t);
    const at = this.target(t);
    const free = still || this.drag.on ? 0 : 1;
    this.par.lerp(new Vector2(Math.abs(this.mouse.x) > 1 ? 0 : this.mouse.x, Math.abs(this.mouse.y) > 1 ? 0 : this.mouse.y).multiplyScalar(free), 0.05);
    const az = v.az + this.drag.az + this.par.x * 0.16 + (still ? 0 : Math.sin(t * 0.22) * 0.14);
    const el = clamp(v.el + this.drag.el - this.par.y * 0.07, 0.08, 1.35);
    // Tela estreita: afasta a câmera para a cena caber inteira.
    const dist = v.dist * (aspect < 1.5 ? 1.5 / Math.max(0.45, aspect) : 1);
    this.cam.position.set(at.x + Math.sin(az) * Math.cos(el) * dist, at.y + v.y + Math.sin(el) * dist, at.z + Math.cos(az) * Math.cos(el) * dist);
    this.cam.lookAt(at.x, at.y + v.y, at.z);

    if (Math.abs(this.mouse.x) <= 1 && !this.drag.on) {
      this.ray.setFromCamera(this.mouse, this.cam);
      let hit = this.ray.intersectObjects(this.groups[this.scene].children, false).find((h) => h.object.userData.item)?.object.userData.item as Item | undefined;
      // Alvo maior que a esfera: lojas pequenas continuam fáceis de apontar.
      if (!hit && this.scene === 'lojas') {
        let best = Infinity;
        for (const s of this.stars) {
          const gapTo = this.ray.ray.distanceToPoint(p0.copy(s.item.mesh.position).add(CENTER.lojas)) - s.size;
          if (gapTo < 0.5 && gapTo < best) {
            best = gapTo;
            hit = s.item;
          }
        }
      }
      this.setHot(hit ?? null);
      if (hit) this.o.onHover({ x: ((this.mouse.x + 1) / 2) * this.box.clientWidth, y: ((1 - this.mouse.y) / 2) * this.box.clientHeight, title: hit.title, text: hit.text });
    }
    this.gl.render(this.world, this.cam);

    const w = this.box.clientWidth;
    const h = this.box.clientHeight;
    const p = new Vector3();
    const ready = t - this.fly.start > this.fly.dur * 0.75;
    for (const tag of this.tags) {
      p.copy(tag.pos).add(CENTER[tag.scene]);
      p.y += tag.dy;
      p.project(this.cam);
      const on = tag.scene === this.scene && ready && p.z < 1;
      tag.el.style.opacity = on ? '1' : '0';
      if (on) tag.el.style.transform = `translate(-50%,-50%) translate(${(((p.x + 1) / 2) * w).toFixed(1)}px,${(((1 - p.y) / 2) * h).toFixed(1)}px)`;
    }

    this.raf = requestAnimationFrame(this.frame);
  };

  dispose() {
    cancelAnimationFrame(this.raf);
    this.visible = false;
    this.off.forEach((f) => f());
    this.world.traverse((x) => {
      const m = x as Mesh;
      m.geometry?.dispose();
      for (const mat of m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : []) {
        (mat as MeshBasicMaterial).map?.dispose();
        mat.dispose();
      }
    });
    this.gl.dispose();
    this.gl.forceContextLoss();
    this.gl.domElement.remove();
    this.labels.remove();
  }
}
