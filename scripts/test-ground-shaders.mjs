/** Compile+link every ground/terrain/building program in WebGL1 and WebGL2 and verify WebGL2 sub-rectangle
 * texture uploads (UNPACK_SKIP_*). SwiftShader: correctness only, never a hardware performance claim. */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { __groundShaderSources as shaders } from '../src/reference/engine/ground3dWebGL.ts';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  const result = await page.evaluate((shaders) => {
    const programs = [];
    for (const kind of ['webgl', 'webgl2']) {
      const gl = document.createElement('canvas').getContext(kind); if (!gl) throw Error(kind + ' unavailable');
      for (const [name, [vs, fs]] of Object.entries(shaders)) {
        const prog = gl.createProgram();
        for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
          const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
          if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw Error(`${kind}/${name}: ${gl.getShaderInfoLog(sh)}`);
          gl.attachShader(prog, sh);
        }
        gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog));
        programs.push(`${kind}/${name}`);
      }
    }
    // Sub-rectangle upload from a canvas into an existing texture (the Mach-1 tile path).
    const src = document.createElement('canvas'); src.width = src.height = 64;
    const c2 = src.getContext('2d'); c2.fillStyle = 'rgb(10,20,30)'; c2.fillRect(0, 0, 64, 64); c2.fillStyle = 'rgb(200,100,50)'; c2.fillRect(16, 16, 16, 16);
    const gl = document.createElement('canvas').getContext('webgl2');
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(64 * 64 * 4));
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 16); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 16);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 16, 16, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const inside = new Uint8Array(4), outside = new Uint8Array(4);
    gl.readPixels(20, 20, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, inside); gl.readPixels(5, 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, outside);
    return { programs, inside: [...inside], outside: [...outside] };
  }, shaders);
  assert.equal(result.programs.length, 6);
  assert.deepEqual(result.inside.slice(0, 3), [200, 100, 50], 'sub-rect upload copied wrong pixels');
  assert.deepEqual(result.outside, [0, 0, 0, 0], 'sub-rect upload overwrote pixels outside the tile');
  console.log('PASS shader compile/link: ' + result.programs.join(', ') + ' · WebGL2 sub-rect upload exact');
  fs.writeFileSync('test-results/ground-shaders.json', JSON.stringify({ passed: true, testedAt: new Date().toISOString(), ...result, engine: 'SwiftShader correctness only; no hardware performance claim' }, null, 2) + '\n');
} finally { await browser.close(); }
