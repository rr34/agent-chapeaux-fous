import React, { useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
import { FontLoader } from "three/addons/loaders/FontLoader.js";
import typeface from "three/examples/fonts/helvetiker_bold.typeface.json";

const font = new FontLoader().parse(typeface);
const points = 100;
const wordHeight = 1.4;
const accents = [0x68dec6, 0x86cafa, 0xffbd7e];

export function createSpeechWordGeometry(word, depth = 0.25) {
  const geometry = new TextGeometry(word, { font, size: wordHeight, depth,
    curveSegments: 5, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.035, bevelSegments: 2 });
  return geometry.center();
}

export function SpeechWords({ width, height, word, wordIndex, ageMs, energy, brightness, pitch, onset, frame, decorations, renderScale = 1 }) {
  const canvas = useRef(null);
  const graphics = useRef(null);

  useLayoutEffect(() => {
    const renderer = new THREE.WebGLRenderer({ canvas: canvas.current, alpha: true, antialias: true });
    renderer.setSize(Math.round(width * renderScale), Math.round(height * renderScale), false);
    const scene = new THREE.Scene();
    const viewWidth = Math.max(7, 4.6 * width / height);
    const viewHeight = viewWidth * height / width;
    const camera = new THREE.OrthographicCamera(-viewWidth / 2, viewWidth / 2, viewHeight / 2, -viewHeight / 2, 0.1, 50);
    camera.position.set(0, 0, 10);
    scene.add(new THREE.HemisphereLight(0xf4fdff, 0x303461, 2.4));
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(-3, 4, 6);
    scene.add(key);

    const wordMaterial = new THREE.MeshStandardMaterial({ color: accents[0], roughness: 0.43, metalness: 0.18 });
    const letters = new THREE.Mesh(new THREE.BufferGeometry(), wordMaterial);
    scene.add(letters);
    const position = new THREE.BufferAttribute(new Float32Array(points * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const string = new THREE.Line(new THREE.BufferGeometry().setAttribute("position", position),
      new THREE.LineBasicMaterial({ color: 0x69efd5 }));
    string.frustumCulled = false;
    if (decorations) scene.add(string);
    const ripple = new THREE.Mesh(new THREE.RingGeometry(0.97, 1, 80),
      new THREE.MeshBasicMaterial({ color: accents[0], transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    ripple.position.set(0, -1.02, -0.5);
    ripple.scale.y = 0.22;
    if (decorations) scene.add(ripple);
    graphics.current = { renderer, scene, camera, viewWidth, position, letters, ripple, text: "" };
    return () => {
      graphics.current = null;
      for (const entry of [letters, string, ripple]) {
        entry.geometry.dispose();
        entry.material.dispose();
      }
      renderer.dispose();
    };
  }, [width, height, decorations, renderScale]);

  useLayoutEffect(() => {
    const { renderer, scene, camera, viewWidth, letters, position, ripple } = graphics.current;
    if (word && graphics.current.text !== word) {
      graphics.current.text = word;
      letters.geometry.dispose();
      letters.geometry = createSpeechWordGeometry(word);
      const box = letters.geometry.boundingBox;
      const wordWidth = box.max.x - box.min.x;
      graphics.current.fit = Math.min(1, (viewWidth - 1) / Math.max(1, wordWidth));
    }
    const rise = Math.min(1, Math.max(0, ageMs) / 130);
    const eased = 1 - (1 - rise) ** 3;
    const color = accents[Math.max(0, wordIndex) % accents.length];
    letters.visible = Boolean(word);
    letters.material.color.setHex(color);
    letters.scale.setScalar((graphics.current.fit ?? 1) * (0.72 + 0.28 * eased) * (1 + 0.05 * energy));
    letters.position.y = -0.68 + 0.92 * eased + pitch * 0.2 + Math.sin(frame * 0.77) * energy * 0.12;
    letters.rotation.set(0.11 + energy * Math.cos(frame * 0.6) * 0.08,
      -0.23 + 0.30 * eased + energy * Math.sin(frame * 0.54) * 0.09, 0);
    const wave = 0.03 + (word ? 0.38 * energy : 0);
    for (let index = 0; index < points; index++) {
      const fraction = index / (points - 1);
      position.setXYZ(index, (fraction - 0.5) * (viewWidth - 0.55),
        -1.02 + Math.sin(fraction * Math.PI) * Math.sin(fraction * 24 - frame * 0.48) * wave
        + Math.sin(fraction * 51 - frame * 0.9) * energy * brightness * 0.08, 0);
    }
    position.needsUpdate = true;
    const spread = Math.max(0, ageMs) / 420;
    ripple.visible = Boolean(word && spread < 1);
    ripple.scale.set(0.25 + spread * 3, 0.12 + spread * 0.46, 1);
    ripple.material.color.setHex(color);
    ripple.material.opacity = Math.max(0, 1 - spread) * (0.16 + energy * 0.36 + onset * 0.28);
    renderer.render(scene, camera);
  }, [width, height, word, wordIndex, ageMs, energy, brightness, pitch, onset, frame, decorations, renderScale]);

  return <canvas ref={canvas} style={{ display: "block", width: "100%", height: "100%" }} />;
}
