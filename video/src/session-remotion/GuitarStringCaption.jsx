import React, { useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { captionAudioAt, driftMs, guitarStringPoint, guitarStringProgress, guitarStringWordsAt } from "./guitar-string-motion.mjs";
import { createSpeechWordGeometry } from "./SpeechWords.jsx";

const rgb = [0xff3c56, 0x40f778, 0x4089ff];
const white = new THREE.Color(0xffffff);
const stringSamples = 120;
const shardsPerBurst = 12;
const shardLifeMs = 760;

function drawShards(shards, transform, words, audioAt, positionOnScreen) {
  let count = 0;
  for (const word of words) {
    const pulse = audioAt(word.landingMs + 880);
    const bursts = pulse[0] > 0.45 || pulse[3] > 0.28 ? [0, 880] : [0];
    for (const offset of bursts) {
      const age = word.driftAge - offset;
      if (age < 0 || age >= shardLifeMs) continue;
      const born = word.landingMs + offset;
      const audio = audioAt(born);
      const t = age / shardLifeMs;
      const origin = guitarStringPoint(guitarStringProgress(offset / driftMs), born, audio);
      for (let i = 0; i < shardsPerBurst; i++) {
        if (count === shards.instanceMatrix.count) break;
        const angle = i * 2.39996 + word.index * 0.91;
        const velocity = (0.08 + 0.08 * audio[0] + 0.04 * audio[3]) * (0.55 + (i % 5) * 0.18);
        const radius = Math.sqrt(t) * velocity;
        const depth = origin.depth + Math.sin(angle * 2) * t * 5;
        positionOnScreen(transform.position, origin.x + Math.cos(angle) * radius,
          origin.y + Math.sin(angle) * radius - t * t * 0.07, depth);
        transform.rotation.set(angle + t * 5, angle * 2 - t * 7, t * 8 + angle);
        const particleSize = (0.045 + (i % 3) * 0.019) * (1 - t) * (1 + 0.45 * audio[0]);
        transform.scale.set(particleSize, particleSize * 2.1, particleSize * 0.7);
        transform.updateMatrix();
        shards.setMatrixAt(count++, transform.matrix);
      }
    }
  }
  shards.count = count;
  shards.instanceMatrix.needsUpdate = true;
}

function createScene(canvas, width, height) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setSize(width, height, false);
  renderer.setClearColor(0, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(39, width / height, 0.1, 120);
  camera.position.z = 20;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x72809c, 2.1));
  const light = new THREE.DirectionalLight(0xffffff, 2.5);
  light.position.set(-3, 5, 7);
  scene.add(light);
  const halfHeightAtUnitDepth = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  function positionOnScreen(target, x, y, depth) {
    const halfHeight = halfHeightAtUnitDepth * depth;
    return target.set(x * halfHeight * camera.aspect, y * halfHeight, camera.position.z - depth);
  }
  const filament = [-1, 0, 1].map((coil) => {
    const geometry = new THREE.BufferGeometry();
    const positions = new THREE.BufferAttribute(new Float32Array(stringSamples * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("position", positions);
    const material = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false });
    const line = new THREE.Line(geometry, material);
    line.frustumCulled = false;
    scene.add(line);
    return { coil, positions, line };
  });
  const shards = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(1), new THREE.MeshBasicMaterial({ color: 0xffffff }), 320);
  shards.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shards.frustumCulled = false;
  scene.add(shards);
  const transform = new THREE.Object3D();
  const point = new THREE.Vector3();
  const color = new THREE.Color();
  const meshes = new Map();

  function removeWord(index, mesh) {
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    meshes.delete(index);
  }

  function draw(words, timeMs, audioAt) {
    const audio = audioAt(timeMs);
    const [energy, brightness, pitch, onset] = audio;
    const active = new Set(words.map(({ index }) => index));
    for (const [index, mesh] of meshes) {
      if (!active.has(index)) removeWord(index, mesh);
    }
    const trail = words.reduce((visible, word) => Math.max(visible, word.mix * word.opacity), 0);
    for (const { coil, positions, line } of filament) {
      line.visible = trail > 0;
      if (!line.visible) continue;
      for (let i = 0; i < stringSamples; i++) {
        const { x, y, depth } = guitarStringPoint(i / (stringSamples - 1), timeMs, audio, coil);
        positionOnScreen(point, x, y - 0.065 * 14 / depth, depth);
        positions.setXYZ(i, point.x, point.y, point.z);
      }
      positions.needsUpdate = true;
      line.material.opacity = trail * (coil === 0 ? 0.43 + 0.40 * energy : 0.16 + 0.26 * energy + 0.13 * onset);
    }
    for (const word of words) {
      let mesh = meshes.get(word.index);
      if (!mesh || mesh.userData.text !== word.text) {
        if (mesh) removeWord(word.index, mesh);
        mesh = new THREE.Mesh(createSpeechWordGeometry(word.text),
          new THREE.MeshStandardMaterial({ roughness: 0.43, metalness: 0.12, transparent: true }));
        mesh.userData.text = word.text;
        meshes.set(word.index, mesh);
        scene.add(mesh);
      }
      const path = guitarStringPoint(word.progress, timeMs, audio);
      const progressPhase = word.index * 0.9 - timeMs * 0.013;
      const mix = word.mix;
      const pop = 1 - (1 - Math.min(1, word.ageMs / 130)) ** 3;
      const x = path.x * mix;
      const y = THREE.MathUtils.lerp(-0.075 + pop * 0.085, path.y + 0.021, mix);
      const depth = THREE.MathUtils.lerp(20, path.depth, mix);
      positionOnScreen(mesh.position, x, y, depth);
      color.setHex(rgb[word.index % rgb.length]).lerp(white, mix);
      mesh.material.color.copy(color);
      mesh.material.emissive.copy(color);
      mesh.material.emissiveIntensity = 0.12 + 0.18 * mix + 0.12 * onset;
      mesh.material.opacity = word.opacity;
      const box = mesh.geometry.boundingBox;
      const textWidth = Math.max(1, box.max.x - box.min.x);
      const widthLimit = THREE.MathUtils.lerp(1.5, 0.49, mix) * halfHeightAtUnitDepth * depth * camera.aspect / textWidth;
      const bounce = (0.66 + 0.34 * pop) * (1 + 0.12 * energy * Math.sin(progressPhase) + 0.10 * onset);
      mesh.scale.setScalar(Math.min(widthLimit, THREE.MathUtils.lerp(1.15, 0.67, mix) * bounce));
      mesh.rotation.set(
        0.11 + mix * (0.21 * Math.sin(progressPhase) + 0.11 * pitch),
        -0.24 + 0.3 * pop + mix * (0.39 + 0.22 * brightness) * Math.cos(progressPhase),
        mix * (0.15 + 0.20 * energy) * Math.sin(progressPhase * 1.3),
      );
    }
    drawShards(shards, transform, words, audioAt, positionOnScreen);
    renderer.render(scene, camera);
  }

  return {
    draw,
    dispose() {
      for (const [index, mesh] of meshes) removeWord(index, mesh);
      for (const { line } of filament) {
        line.geometry.dispose();
        line.material.dispose();
      }
      shards.geometry.dispose();
      shards.material.dispose();
      shards.dispose();
      renderer.dispose();
    },
  };
}

export function GuitarStringWords({ input, frame, width, height, fps }) {
  const canvas = useRef(null);
  const scene = useRef(null);
  useLayoutEffect(() => {
    scene.current = createScene(canvas.current, width, height);
    return () => scene.current.dispose();
  }, [width, height]);
  useLayoutEffect(() => {
    const timeMs = frame * 1000 / fps;
    scene.current.draw(guitarStringWordsAt(input.captions, timeMs), timeMs,
      (at) => captionAudioAt(input.audioFeatures, at, fps));
  }, [input, frame, width, height, fps]);
  return <canvas ref={canvas} style={{ display: "block", width: "100%", height: "100%" }} />;
}

export function GuitarStringCaption({ input }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  return <GuitarStringWords input={input} frame={frame} width={width} height={height} fps={fps} />;
}
