import { Vector3 } from "three";
import { TessellateModifier } from "three/addons/modifiers/TessellateModifier.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";

const tessellate = new TessellateModifier(0.30, 4);
const primaryWave = [6.2, 2.4, 3.0];
const secondaryWave = [-2.1, 9.0, 2.0];
const secondaryPhase = 1.38;
const secondaryHeight = 0.38;
const glslVector = (wave) => `vec3(${wave.map((value) => value.toFixed(1)).join(", ")})`;
export const guitarStringRainbow = `
  vec3 guitarStringRainbow(float hue) {
    vec3 band = clamp(abs(mod(hue * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return vec3(0.015) + 0.62 * band;
  }
`;

export function rippleHeight(x, y, z, [phase, strength]) {
  const first = x * primaryWave[0] + y * primaryWave[1] + z * primaryWave[2] - phase;
  const second = x * secondaryWave[0] + y * secondaryWave[1] + z * secondaryWave[2] - secondaryPhase * phase;
  return strength * (Math.sin(first) + secondaryHeight * Math.sin(second));
}

const ripple = `
  uniform vec3 speechRipple;
  varying vec3 letterPosition;
  varying vec3 letterNormal;
  float rippleWave(vec3 p) {
    float phase = speechRipple.x;
    float first = sin(dot(p, ${glslVector(primaryWave)}) - phase);
    float second = sin(dot(p, ${glslVector(secondaryWave)}) - phase * ${secondaryPhase});
    return first + ${secondaryHeight} * second;
  }
`;

export function rippleWordGeometry(geometry) {
  // Extruded letter faces are otherwise made of long, flat triangles.
  geometry.deleteAttribute("uv");
  const surface = tessellate.modify(geometry);
  geometry.dispose();
  const indexed = mergeVertices(surface);
  surface.dispose();
  indexed.computeBoundingBox();
  return indexed;
}

export function configureRippleSurface(material, wordWidth) {
  const speechRipple = { value: new Vector3() };
  const arrival = { value: new Vector3(wordWidth, 0, 0) };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.speechRipple = speechRipple;
    shader.uniforms.arrival = arrival;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${ripple}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        letterPosition = position;
        letterNormal = normal;
        // Use the same displacement on both sides of a beveled edge, where
        // the two faces can have different normals at the same point.
        transformed.z += speechRipple.y * rippleWave(position);
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${ripple}\n${guitarStringRainbow}\nuniform vec4 arrival;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        float hue = fract(letterPosition.x / arrival.x + 0.5 - arrival.y);
        float trough = -rippleWave(letterPosition) / ${1 + secondaryHeight};
        float band = smoothstep(0.10, 0.77, trough);
        vec3 trail = vec3(1.0 - band * speechRipple.z);
        float bevel = 0.58 + 0.42 * abs(normalize(letterNormal).z);
        diffuseColor.rgb *= mix(guitarStringRainbow(hue) * bevel, trail, arrival.z);
      `);
  };
  return { speech: speechRipple.value, arrival: arrival.value };
}
