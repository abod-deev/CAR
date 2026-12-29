import fs from 'fs';
import * as THREE from 'three';

const buf = fs.readFileSync('public/models/fj60_1985.glb');
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
const binStart = 28 + jsonLen;

const readAcc = (accIdx: number) => {
  const acc = json.accessors[accIdx];
  const bv = json.bufferViews[acc.bufferView];
  const off = binStart + (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const n = acc.count * 3;
  const slice = buf.buffer.slice(buf.byteOffset + off, buf.byteOffset + off + n * 4);
  return { arr: new Float32Array(slice), count: acc.count };
};
const mat = (i: number) => {
  const m = new THREE.Matrix4();
  if (json.nodes[i].matrix) m.fromArray(json.nodes[i].matrix);
  return m;
};
const mBase = mat(0).multiply(mat(1)).multiply(mat(2));
const mCyl = mBase.clone().multiply(mat(5));
const mObj = mBase.clone().multiply(mat(3));
const posCyl = readAcc(json.meshes[1].primitives[0].attributes.POSITION);
const posObj = readAcc(json.meshes[0].primitives[0].attributes.POSITION);

const tv = new THREE.Vector3();
const rotY = new THREE.Matrix4().makeRotationY(Math.PI);
const bRot = new THREE.Box3();
for (let i = 0; i < posCyl.count; i++) {
  bRot.expandByPoint(tv.set(posCyl.arr[i*3], posCyl.arr[i*3+1], posCyl.arr[i*3+2]).applyMatrix4(mCyl).applyMatrix4(rotY));
}
const scale = 4.675 / bRot.getSize(new THREE.Vector3()).z;
const center = bRot.getCenter(new THREE.Vector3()).multiplyScalar(scale);
const minY = bRot.min.y * scale;
const toNorm = new THREE.Matrix4()
  .makeTranslation(-center.x, -minY, -center.z)
  .multiply(new THREE.Matrix4().makeScale(scale, scale, scale))
  .multiply(rotY)
  .multiply(mCyl);
const toNormObj = new THREE.Matrix4()
  .makeTranslation(-center.x, -minY, -center.z)
  .multiply(new THREE.Matrix4().makeScale(scale, scale, scale))
  .multiply(rotY)
  .multiply(mObj);

console.log('=== ROOF PROFILE BY Z SLICE (Cylinder002 vertices Y > 1.55) ===');
for (let z = -0.6; z <= 2.35; z += 0.2) {
  let maxY = -Infinity;
  let maxX = 0;
  let railY = -Infinity;
  for (let i = 0; i < posCyl.count; i++) {
    tv.set(posCyl.arr[i*3], posCyl.arr[i*3+1], posCyl.arr[i*3+2]).applyMatrix4(toNorm);
    if (tv.z >= z && tv.z < z + 0.2 && tv.y > 1.50) {
      if (tv.y > maxY) maxY = tv.y;
      if (Math.abs(tv.x) > maxX) maxX = Math.abs(tv.x);
      if (Math.abs(tv.x) > 0.55 && tv.y > railY) railY = tv.y;
    }
  }
  if (maxY > 0) {
    console.log(`  Z[${z.toFixed(2)}..${(z+0.2).toFixed(2)}]: maxY=${maxY.toFixed(3)} railY(|x|>0.55)=${railY > 0 ? railY.toFixed(3) : '-'} maxHalfWidth=${maxX.toFixed(3)}`);
  }
}

console.log('=== ROOF CROSS-SECTION BY |X| (for Z in [0.1, 2.0]) ===');
for (let x = 0.0; x <= 0.85; x += 0.1) {
  let maxY = -Infinity;
  for (let i = 0; i < posCyl.count; i++) {
    tv.set(posCyl.arr[i*3], posCyl.arr[i*3+1], posCyl.arr[i*3+2]).applyMatrix4(toNorm);
    if (tv.z >= 0.1 && tv.z <= 2.0 && Math.abs(tv.x) >= x && Math.abs(tv.x) < x + 0.1 && tv.y > 1.50) {
      if (tv.y > maxY) maxY = tv.y;
    }
  }
  console.log(`  |X|[${x.toFixed(1)}..${(x+0.1).toFixed(1)}]: maxY=${maxY > 0 ? maxY.toFixed(3) : '-'}`);
}

console.log('=== GLASS TOP EDGE BY |X| (for Z in [0.1, 2.0]) ===');
for (let x = 0.6; x <= 0.85; x += 0.05) {
  let maxY = -Infinity;
  for (let i = 0; i < posObj.count; i++) {
    tv.set(posObj.arr[i*3], posObj.arr[i*3+1], posObj.arr[i*3+2]).applyMatrix4(toNormObj);
    if (tv.z >= 0.1 && tv.z <= 2.0 && Math.abs(tv.x) >= x && Math.abs(tv.x) < x + 0.05) {
      if (tv.y > maxY) maxY = tv.y;
    }
  }
  console.log(`  glass |X|[${x.toFixed(2)}..${(x+0.05).toFixed(2)}]: maxY=${maxY > 0 ? maxY.toFixed(3) : '-'}`);
}
