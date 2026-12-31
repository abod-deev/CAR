import * as THREE from 'three';

interface DustParticle {
  sprite: THREE.Sprite;
  active: boolean;
  age: number;
  life: number;
  vx: number;
  vy: number;
  vz: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
}

export class DustSystem {
  public readonly group = new THREE.Group();
  private particles: DustParticle[] = [];
  private cursor = 0;

  constructor(dustTexture: THREE.CanvasTexture, count = 90) {
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: dustTexture,
        color: new THREE.Color('#c8a87e'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.group.add(sprite);
      this.particles.push({
        sprite,
        active: false,
        age: 0,
        life: 1,
        vx: 0,
        vy: 0,
        vz: 0,
        startScale: 0.4,
        endScale: 2.2,
        baseOpacity: 0.35,
      });
    }
  }

  public emit(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    startScale = 0.5,
    endScale = 2.6,
    opacity = 0.42,
    tintHex?: number,
  ): void {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.particles.length;

    p.active = true;
    p.age = 0;
    p.life = 0.85 + Math.random() * 0.7;
    p.vx = vx + (Math.random() - 0.5) * 1.1;
    p.vy = vy + Math.random() * 0.6;
    p.vz = vz + (Math.random() - 0.5) * 1.1;
    p.startScale = startScale;
    p.endScale = endScale;
    p.baseOpacity = opacity;

    p.sprite.position.set(x, y, z);
    p.sprite.scale.set(startScale, startScale, 1);
    p.sprite.visible = true;
    const mat = p.sprite.material;
    mat.opacity = opacity;
    mat.rotation = Math.random() * Math.PI * 2;
    if (tintHex !== undefined) {
      mat.color.setHex(tintHex);
    } else {
      mat.color.setHex(0xc8a87e);
    }
  }

  public update(dt: number, ambientDim = 1): void {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      const t = p.age / p.life;
      p.sprite.position.x += p.vx * dt;
      p.sprite.position.y += p.vy * dt;
      p.sprite.position.z += p.vz * dt;
      p.vx *= 1 - 1.4 * dt;
      p.vz *= 1 - 1.4 * dt;
      p.vy += 0.35 * dt;

      const s = p.startScale + (p.endScale - p.startScale) * t;
      p.sprite.scale.set(s, s, 1);
      const fade = Math.sin(t * Math.PI) * (1 - t * 0.45);
      p.sprite.material.opacity = Math.max(0, p.baseOpacity * fade * ambientDim);
    }
  }

  public clear(): void {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.active = false;
      p.age = 0;
      p.sprite.visible = false;
      p.sprite.material.opacity = 0;
    }
    this.cursor = 0;
  }

  public dispose(): void {
    this.particles.forEach((p) => {
      p.sprite.material.dispose();
    });
  }
}
