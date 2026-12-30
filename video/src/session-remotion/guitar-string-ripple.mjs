import { Vector3 } from "three";
import { TessellateModifier } from "three/addons/modifiers/TessellateModifier.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";

const tessellate = new TessellateModifier(0.30, 4);
const primaryWave = [6.2, 2.4, 3.0];
const secondaryWave = [-2.1, 9.0, 2.0];
const secondaryPhase = 1.38;
const secondaryHeight = 0.38;
const glslVector = (wave) => `vec3(${wave.map((value) => value.toFixed(1)).join(", ")})`;

export function rippleHeight(x, y, z, [phase, strength]) {
  const first = x * primaryWave[0] + y * primaryWave[1] + z * primaryWave[2] - phase;
  const second = x * secondaryWave[0] + y * secondaryWave[1] + z * secondaryWave[2] - secondaryPhase * phase;
  return strength * (Math.sin(first) + secondaryHeight * Math.sin(second));
}

const ripple = `
  uniform vec3 speechRipple;
  varying vec3 letterPosition;
  float rippleHeight(vec3 p) {
    float phase = speechRipple.x;
    float first = sin(dot(p, ${glslVector(primaryWave)}) - phase);
    float second = sin(dot(p, ${glslVector(secondaryWave)}) - phase * ${secondaryPhase});
    return speechRipple.y * (first + ${secondaryHeight} * second);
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

export function configureRippleSurface(material) {
  const speechRipple = { value: new Vector3() };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.speechRipple = speechRipple;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${ripple}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        letterPosition = position;
        // Use the same displacement on both sides of a beveled edge, where
        // the two faces can have different normals at the same point.
        transformed.z += rippleHeight(position);
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${ripple}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        float height = rippleHeight(letterPosition);
        float ridge = 0.5 + 0.5 * height / (${1 + secondaryHeight} * speechRipple.y);
        float grain = sin(letterPosition.x * 27.0) * sin(letterPosition.y * 31.0) * 0.035;
        diffuseColor.rgb *= vec3(0.73 + (ridge - 0.5) * speechRipple.z + grain);
      `)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        // Reconstruct surface slopes per pixel so the highlights travel
        // across even the smallest letters as they recede.
        vec3 dx = dFdx(-vViewPosition);
        vec3 dy = dFdy(-vViewPosition);
        vec3 slopeX = cross(dy, normal);
        vec3 slopeY = cross(normal, dx);
        float alignment = dot(dx, slopeX) * faceDirection;
        vec3 gradient = dFdx(height) * slopeX + dFdy(height) * slopeY;
        normal = normalize(normal - sign(alignment) * gradient / max(abs(alignment), 0.0000001));
      `);
  };
  return speechRipple.value;
}
