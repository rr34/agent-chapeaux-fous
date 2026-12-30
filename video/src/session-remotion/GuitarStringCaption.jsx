import React, { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useCurrentFrame, useDelayRender, useVideoConfig } from "remotion";
import {
  captionAudioAt, deformGuitarStringVertex, driftMs, fixedGuitarStringLandings, guitarStringCenterline, guitarStringPoint,
  guitarStringProgress, guitarStringSurfaceBursts, guitarStringSurfaceMotion, guitarStringWordAt, guitarStringWordsAt, surfaceShardLifeMs,
  guitarStringV3Point, guitarStringV3Pop, guitarStringV3Ripple, guitarStringV3SpeechAt, guitarStringV3TrailScale,
} from "./guitar-string-motion.mjs";
import { configureRippleSurface, guitarStringRainbow, rippleHeight, rippleWordGeometry } from "./guitar-string-ripple.mjs";
import { createSpeechWordGeometry } from "./SpeechWords.jsx";

const rgb = [0xff3c56, 0x40f778, 0x4089ff];
const white = new THREE.Color(0xffffff);
const stringSamples = 120;
const shardsPerBurst = 12;
const shardLifeMs = 760;

function drawArrivalShards(shards, transform, words, audioAt, positionOnScreen) {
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

function configureRainbowSurface(mesh) {
  const wave = {
    phase: { value: 0 }, trail: { value: 0 },
    width: { value: Math.max(1, mesh.geometry.boundingBox.max.x - mesh.geometry.boundingBox.min.x) },
    motion: { value: new THREE.Vector3() },
  };
  mesh.material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { wavePhase: wave.phase, waveTrail: wave.trail, wordWidth: wave.width, surfaceMotion: wave.motion });
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
      uniform float wordWidth;
      uniform vec3 surfaceMotion;
      varying float wordX;
      mat2 wordTwist(float x) {
        float twist = sin(x * 1.6 - surfaceMotion.x) * surfaceMotion.y * 1.65;
        return mat2(cos(twist), sin(twist), -sin(twist), cos(twist));
      }`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
        objectNormal.yz = wordTwist(position.x) * objectNormal.yz;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        wordX = position.x / wordWidth + 0.5;
        float phase = surfaceMotion.x;
        float strength = surfaceMotion.y;
        float pulse = surfaceMotion.z;
        vec2 twisted = wordTwist(position.x) * position.yz;
        transformed.x = position.x * (1.0 + pulse * 0.35) + sin(position.y * 3.0 + phase) * strength * 0.24;
        transformed.y = twisted.x * (1.0 + pulse) + sin(position.x * 2.3 - phase) * strength * 0.58;
        transformed.z = twisted.y * (1.0 + pulse * 0.75) + sin(position.x * 2.7 + position.y * 2.1 - phase * 1.2) * strength;`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>",
      `#include <common>\nuniform float wavePhase;\nuniform float waveTrail;\nvarying float wordX;\n${guitarStringRainbow}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        float hue = fract(wordX - wavePhase);
        diffuseColor.rgb *= mix(guitarStringRainbow(hue), vec3(1.0), waveTrail);`);
  };
  mesh.userData.wave = wave;
}

function createScene(canvas, width, height, wordsOnly, { rgbPop, surfaceRipples, renderScale } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setSize(Math.round(width * renderScale), Math.round(height * renderScale), false);
  renderer.setClearColor(0, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(39, width / height, 0.1, 120);
  camera.position.z = 20;
  if (!surfaceRipples) {
    scene.add(new THREE.HemisphereLight(0xffffff, 0x72809c, rgbPop ? 1.25 : 2.1));
    const light = new THREE.DirectionalLight(0xffffff, 2.5);
    light.position.set(-3, 5, 7);
    scene.add(light);
  }
  const halfHeightAtUnitDepth = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  function positionOnScreen(target, x, y, depth) {
    const halfHeight = halfHeightAtUnitDepth * depth;
    return target.set(x * halfHeight * camera.aspect, y * halfHeight, camera.position.z - depth);
  }
  const filament = (wordsOnly ? [] : [-1, 0, 1]).map((coil) => {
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
  const emissionPose = new THREE.Object3D();
  const launch = new THREE.Vector3();
  const color = new THREE.Color();
  const meshes = new Map();
  const pathAxis = new THREE.Vector3();
  const pathUp = new THREE.Vector3();
  const pathNormal = new THREE.Vector3();
  const pathBasis = new THREE.Matrix4();
  const pathRotation = new THREE.Quaternion();

  function removeWord(index, mesh) {
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    meshes.delete(index);
  }

  function alignWordWithPath(target, word, pathAt, roll) {
    const before = pathAt(Math.max(0, word.progress - 0.025));
    const after = pathAt(Math.min(1, word.progress + 0.025));
    positionOnScreen(pathAxis, after.x, after.y + 0.021, after.depth);
    positionOnScreen(pathUp, before.x, before.y + 0.021, before.depth);
    pathAxis.sub(pathUp).normalize();

    // Keep the text baseline along the 3D tangent. The projected eye vector
    // picks the letter faces within the plane perpendicular to that baseline.
    pathNormal.copy(camera.position).sub(target.position);
    pathNormal.addScaledVector(pathAxis, -pathNormal.dot(pathAxis)).normalize();
    pathUp.crossVectors(pathNormal, pathAxis);
    pathRotation.setFromRotationMatrix(pathBasis.makeBasis(pathAxis, pathUp, pathNormal));
    target.quaternion.slerp(pathRotation, word.mix);
    target.rotateX(roll);
  }

  function poseRippleWord(target, word, timeMs, textWidth, fontScale) {
    const pathAt = (progress) => guitarStringV3Point(progress, timeMs);
    const path = pathAt(word.progress);
    const mix = word.mix;
    const entranceDepth = 11;
    const pop = guitarStringV3Pop(word.ageMs);
    const entranceY = -0.48 - 0.045 * (1 - pop);
    positionOnScreen(target.position, mix * path.x, THREE.MathUtils.lerp(entranceY, path.y + 0.021, mix),
      THREE.MathUtils.lerp(entranceDepth, path.depth, mix));
    const fit = halfHeightAtUnitDepth * camera.aspect / textWidth;
    const entranceSize = Math.min(1.15 * entranceDepth / 20, 1.5 * entranceDepth * fit);
    const trailSize = Math.min(1.05, 0.87 * path.depth * fit) * guitarStringV3TrailScale * fontScale;
    target.scale.setScalar(THREE.MathUtils.lerp(entranceSize * (0.64 + 0.36 * pop), trailSize, mix));
    target.rotation.set(0, 0, 0);
    if (mix > 0) alignWordWithPath(target, word, pathAt, Math.max(0, word.driftAge) * (2 * Math.PI / 15_000));
  }

  function poseWord(target, word, timeMs, audio, textWidth, fontScale) {
    const [energy, brightness, pitch, onset] = audio;
    const path = guitarStringPoint(word.progress, timeMs, audio);
    const progressPhase = word.index * 0.9 - timeMs * 0.013;
    const mix = word.mix;
    const pop = 1 - (1 - Math.min(1, word.ageMs / 130)) ** 3;
    const x = path.x * mix;
    const y = THREE.MathUtils.lerp(-0.075 + pop * 0.085, path.y + 0.021, mix);
    const depth = THREE.MathUtils.lerp(20, path.depth, mix);
    positionOnScreen(target.position, x, y, depth);
    const projectedWidth = halfHeightAtUnitDepth * depth * camera.aspect / textWidth;
    const widthLimit = THREE.MathUtils.lerp(1.5, wordsOnly ? 0.43 : 0.49, mix) * projectedWidth;
    const bounce = (0.66 + 0.34 * pop) * (1 + 0.12 * energy * Math.sin(progressPhase) + 0.10 * onset);
    const baseSize = Math.min(widthLimit, THREE.MathUtils.lerp(1.15, wordsOnly ? 0.60 : 0.67, mix) * bounce);
    const size = baseSize * (wordsOnly ? THREE.MathUtils.lerp(1, fontScale, mix) : 1);
    target.scale.setScalar(wordsOnly && fontScale > 1 && mix > 0
      ? Math.min(size, Math.max(widthLimit, 2 * (0.95 - Math.abs(x)) * projectedWidth)) : size);
    const yaw = rgbPop ? -0.72 + 0.22 * pop + 0.14 * Math.sin(word.ageMs / 110) : -0.24 + 0.3 * pop;
    target.rotation.set(
      (rgbPop ? 0.19 : 0.11) + mix * (0.21 * Math.sin(progressPhase) + 0.11 * pitch),
      yaw + mix * (0.39 + 0.22 * brightness) * Math.cos(progressPhase),
      mix * ((wordsOnly ? 0.22 : 0) + (0.15 + 0.20 * energy) * Math.sin(progressPhase * 1.3)),
    );
    if (wordsOnly && mix > 0) {
      const slowRoll = Math.max(0, word.driftAge) * (2 * Math.PI / 12_000);
      alignWordWithPath(target, word, guitarStringCenterline, slowRoll + mix * (0.13 + 0.25 * energy) * Math.sin(progressPhase));
    }
  }

  function drawSurfaceShards(words, audioAt, wordAt, fixedSpacing, fontScale) {
    let count = 0;
    const fragmentScale = surfaceRipples ? 1.8 * guitarStringV3TrailScale * fontScale : 1;
    for (const word of surfaceRipples ? words.toReversed() : words) {
      const mesh = meshes.get(word.index);
      const vertices = mesh.geometry.getAttribute("position");
      const normals = mesh.geometry.getAttribute("normal");
      if (!vertices.count) continue;
      for (const burst of guitarStringSurfaceBursts(word, audioAt, fixedSpacing, surfaceRipples)) {
        const bornWord = wordAt(word.index, burst.born);
        if (!bornWord) continue;
        const motion = surfaceRipples ? guitarStringV3Ripple(burst.born + word.index * 61, burst.audio)
          : guitarStringSurfaceMotion(bornWord, burst.born, burst.audio);
        if (surfaceRipples) poseRippleWord(emissionPose, bornWord, burst.born, mesh.userData.textWidth, fontScale);
        else poseWord(emissionPose, bornWord, burst.born, burst.audio, mesh.userData.textWidth, fontScale);
        emissionPose.updateMatrix();
        const elapsed = burst.age / surfaceShardLifeMs;
        const depth = camera.position.z - emissionPose.position.z;
        const [energy, , , onset] = burst.audio;
        for (let i = 0; i < burst.count && count < shards.instanceMatrix.count; i++) {
          const seed = word.index * 71.37 + burst.index * 19.79 + i * 2.39996;
          let vertex = Math.floor(THREE.MathUtils.euclideanModulo(seed * 0.618034, 1) * vertices.count);
          if (surfaceRipples) {
            let crest = rippleHeight(vertices.getX(vertex), vertices.getY(vertex), vertices.getZ(vertex), motion);
            for (const offset of [0.297, 0.651]) {
              const candidate = (vertex + Math.floor(vertices.count * offset)) % vertices.count;
              const height = rippleHeight(vertices.getX(candidate), vertices.getY(candidate), vertices.getZ(candidate), motion);
              if (height > crest) {
                vertex = candidate;
                crest = height;
              }
            }
            transform.position.fromBufferAttribute(vertices, vertex);
            transform.position.z += crest;
          } else {
            transform.position.set(...deformGuitarStringVertex(vertices.getX(vertex), vertices.getY(vertex), vertices.getZ(vertex), motion));
          }
          transform.position.applyMatrix4(emissionPose.matrix);
          launch.fromBufferAttribute(normals, vertex).applyQuaternion(emissionPose.quaternion);
          point.set(Math.cos(seed), Math.sin(seed), Math.cos(seed * 1.8) * 0.8);
          launch.multiplyScalar(0.52).add(point).normalize();
          const travel = (0.034 + 0.045 * energy + 0.020 * onset) * depth * elapsed * (1.45 - 0.45 * elapsed)
            * (surfaceRipples ? 2.35 * fontScale : 1);
          transform.position.addScaledVector(launch, travel);
          transform.position.y -= elapsed * elapsed * 0.38;
          transform.rotation.set(seed + elapsed * 4, seed * 2 - elapsed * 7, seed + elapsed * 8);
          const size = (0.036 + (i % 3) * 0.018) * (1 - elapsed) * (1 + 0.4 * energy) * fragmentScale;
          transform.scale.set(size, size * 2, size * 0.7);
          transform.updateMatrix();
          shards.setMatrixAt(count++, transform.matrix);
        }
      }
    }
    shards.count = count;
    shards.instanceMatrix.needsUpdate = true;
  }

  function draw(words, timeMs, audioAt, wordAt, fixedSpacing, fontScale, highlighted) {
    const audio = audioAt(timeMs);
    const [energy, , , onset] = audio;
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
        const letters = createSpeechWordGeometry(word.text, surfaceRipples ? 0.64 : rgbPop ? 0.68 : 0.25);
        mesh = new THREE.Mesh(surfaceRipples ? rippleWordGeometry(letters) : letters,
          surfaceRipples ? new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false })
            : new THREE.MeshStandardMaterial({ roughness: 0.43, metalness: 0.12, transparent: true }));
        mesh.userData.text = word.text;
        const box = mesh.geometry.boundingBox;
        mesh.userData.textWidth = Math.max(1, box.max.x - box.min.x);
        if (surfaceRipples) mesh.userData.ripple = configureRippleSurface(mesh.material, mesh.userData.textWidth, box.max.z);
        else if (wordsOnly) configureRainbowSurface(mesh);
        meshes.set(word.index, mesh);
        scene.add(mesh);
      }
      const mix = word.mix;
      if (surfaceRipples) {
        poseRippleWord(mesh, word, timeMs, mesh.userData.textWidth, fontScale);
        const { speech, arrival } = mesh.userData.ripple;
        const [phase, displacement, contrast] = guitarStringV3Ripple(timeMs + word.index * 61, audio);
        speech.set(phase, displacement * mix, contrast);
        arrival.y = timeMs / 1600 + word.index * 0.09;
        arrival.z = mix;
        mesh.renderOrder = mix === 0 ? 1 : 0;
        mesh.material.depthTest = mix > 0;
        mesh.material.opacity = word.opacity;
        continue;
      }
      poseWord(mesh, word, timeMs, audio, mesh.userData.textWidth, fontScale);
      if (wordsOnly) {
        const { wave } = mesh.userData;
        wave.phase.value = timeMs / 1600 + word.index * 0.09;
        wave.trail.value = rgbPop ? 0 : mix;
        wave.motion.value.set(...guitarStringSurfaceMotion(word, timeMs, audio));
        if (highlighted(word.index)) color.setHex(0xffd778);
        else color.copy(white);
      } else {
        color.setHex(rgb[word.index % rgb.length]).lerp(white, mix);
      }
      mesh.material.color.copy(color);
      mesh.material.emissive.copy(color);
      mesh.material.emissiveIntensity = wordsOnly ? 0.028 + 0.20 * mix : 0.12 + 0.18 * mix + 0.12 * onset;
      mesh.material.opacity = rgbPop ? word.opacity * (1 - mix) : word.opacity;
    }
    if (rgbPop) shards.count = 0;
    else if (wordsOnly) drawSurfaceShards(words, audioAt, wordAt, fixedSpacing, fontScale);
    else drawArrivalShards(shards, transform, words, audioAt, positionOnScreen);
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

export function GuitarStringWords({ input, frame, width, height, fps, wordsOnly = false, rgbPop = false, surfaceRipples = false }) {
  const canvas = useRef(null);
  const scene = useRef(null);
  const { cancelRender } = useDelayRender();
  const { captions, audioFeatures, guitarString, renderScale = 1 } = input;
  const fixedSpacing = wordsOnly && guitarString?.spacing === "fixed";
  const fontScale = (guitarString?.fontSizePercent ?? 100) / 100;
  const landings = useMemo(() => fixedSpacing ? fixedGuitarStringLandings(captions) : null, [captions, fixedSpacing]);
  useLayoutEffect(() => {
    const element = canvas.current;
    const renderer = createScene(element, width, height, wordsOnly, { surfaceRipples, renderScale });
    scene.current = renderer;
    const lost = () => cancelRender(new Error("Chromium lost the Guitar String v3 WebGL context."));
    if (surfaceRipples) element.addEventListener("webglcontextlost", lost);
    return () => {
      if (surfaceRipples) element.removeEventListener("webglcontextlost", lost);
      renderer.dispose();
    };
  }, [width, height, wordsOnly, rgbPop, surfaceRipples, renderScale, cancelRender]);
  useLayoutEffect(() => {
    const timeMs = frame * 1000 / fps;
    const words = guitarStringWordsAt(captions, timeMs, landings, surfaceRipples);
    const audioAt = (at) => captionAudioAt(audioFeatures, at, fps);
    scene.current.draw(rgbPop ? words.filter(({ mix }) => mix < 1) : words, timeMs,
      surfaceRipples ? (at) => guitarStringV3SpeechAt(audioAt, at, fps) : audioAt,
      (index, at) => guitarStringWordAt(captions, index, at, landings, surfaceRipples), fixedSpacing, fontScale,
      (index) => captions[index]?.emphasized);
  }, [captions, audioFeatures, frame, width, height, fps, wordsOnly, rgbPop, surfaceRipples, landings, fixedSpacing, fontScale, renderScale]);
  return <canvas ref={canvas} style={{ display: "block", width: "100%", height: "100%" }} />;
}

export function GuitarStringCaption({ input }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  return <GuitarStringWords input={input} frame={frame} width={width} height={height} fps={fps} />;
}

export function GuitarStringCaptionV2({ input, rgbPop = false }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  return <GuitarStringWords input={input} frame={frame} width={width} height={height} fps={fps} wordsOnly rgbPop={rgbPop} />;
}

export function GuitarStringCaptionV3({ input }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  return <GuitarStringWords input={input} frame={frame} width={width} height={height} fps={fps} wordsOnly surfaceRipples />;
}
