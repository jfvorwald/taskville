import { ShaderMaterial, SRGBColorSpace, UniformsLib, UniformsUtils } from "three";

// What MeshLambertMaterial does for a plain color under the ambient, hemisphere and directional
// lights, worked out at each corner. A flat face has one normal and one color, so the result is
// the same, and nothing is left to do for each pixel.
const vertexShader = /* glsl */ `
#include <common>
#include <lights_pars_begin>
uniform float toScreen;
varying vec3 vColor;

void main() {
  vec4 local = vec4( position, 1.0 );
  vec3 facing = normal;
  vec3 tint = vec3( 1.0 );
  #ifdef USE_INSTANCING
    local = instanceMatrix * local;
    // Every face here is square to a box's own axes, which scaling does not turn.
    facing = mat3( instanceMatrix ) * facing;
  #endif
  #ifdef USE_INSTANCING_COLOR
    tint = instanceColor;
  #endif
  vec3 n = normalize( normalMatrix * facing );
  vec3 irradiance = ambientLightColor;
  #if NUM_HEMI_LIGHTS > 0
    for ( int i = 0; i < NUM_HEMI_LIGHTS; i ++ ) {
      irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], n );
    }
  #endif
  #if NUM_DIR_LIGHTS > 0
    for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
      irradiance += saturate( dot( n, directionalLights[ i ].direction ) ) * directionalLights[ i ].color;
    }
  #endif
  vec3 lit = irradiance * tint * RECIPROCAL_PI;
  // The screen takes sRGB; a picture taken aside stays linear, as three's own materials leave it.
  vColor = toScreen > 0.5
    ? mix( pow( lit, vec3( 0.41666 ) ) * 1.055 - 0.055, lit * 12.92, vec3( lessThanEqual( lit, vec3( 0.0031308 ) ) ) )
    : lit;
  gl_Position = projectionMatrix * modelViewMatrix * local;
}
`;

const fragmentShader = /* glsl */ `
varying vec3 vColor;

void main() {
  gl_FragColor = vec4( vColor, 1.0 );
}
`;

/** A material for instanced boxes in flat colors, lit as Lambert but once per corner. */
export function flatLitMaterial(): ShaderMaterial {
  const material = new ShaderMaterial({
    lights: true,
    uniforms: UniformsUtils.merge([UniformsLib.lights, { toScreen: { value: 1 } }]),
    vertexShader,
    fragmentShader,
  });
  material.onBeforeRender = (renderer) => {
    const screen =
      renderer.getRenderTarget() === null && renderer.outputColorSpace === SRGBColorSpace ? 1 : 0;
    const uniform = material.uniforms.toScreen as { value: number };
    if (uniform.value === screen) return;
    uniform.value = screen;
    material.uniformsNeedUpdate = true;
  };
  return material;
}
