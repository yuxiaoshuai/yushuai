import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutlinePass } from 'three/examples/jsm/postprocessing/OutlinePass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export function createReprocessing(app) {
  const size = new THREE.Vector2(app.width, app.height);
  app.bloomLayer = new THREE.Layers();
  app.bloomLayer.set(1);

  const bloomPass = new UnrealBloomPass(size, 0.852, 0.5, 0.164);
  const bloomComposer = new EffectComposer(app.renderer);
  bloomComposer.renderToScreen = false;
  bloomComposer.addPass(new RenderPass(app.scene, app.camera));
  bloomComposer.addPass(bloomPass);

  const outlinePass = new OutlinePass(size, app.scene, app.camera);
  Object.assign(outlinePass, {
    edgeStrength: 10, edgeGlow: 1, edgeThickness: 4, pulsePeriod: 1, usePatternTexture: false,
  });
  outlinePass.visibleEdgeColor.set('#ff0000');
  outlinePass.hiddenEdgeColor.set('#ff0000');
  outlinePass.selectedObjects = app.selectedObjects;
  app.outlinePass = outlinePass;
  bloomComposer.addPass(outlinePass);

  const finalPass = new ShaderPass(new THREE.ShaderMaterial({
    uniforms: {
      baseTexture: { value: null },
      bloomTexture: { value: bloomComposer.renderTarget2.texture },
    },
    vertexShader: `varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `uniform sampler2D baseTexture;
      uniform sampler2D bloomTexture;
      varying vec2 vUv;
      void main() {
        gl_FragColor = texture2D(baseTexture, vUv) + texture2D(bloomTexture, vUv);
      }`,
  }), 'baseTexture');
  const finalComposer = new EffectComposer(app.renderer);
  finalComposer.addPass(new RenderPass(app.scene, app.camera));
  finalComposer.addPass(finalPass);
  finalComposer.addPass(new OutputPass());
  app.bloomComposer = bloomComposer;
  app.finalComposer = finalComposer;
  app.resize();
  return bloomComposer;
}
