/* global OffscreenCanvas */
/*
 * GPU 2× upscaler for the raster refinement worker (WebGL2, OffscreenCanvas).
 *
 * One fragment pass per tile instead of ~200k JavaScript per-pixel operations:
 *   - 4×4 Catmull-Rom interpolation in PREMULTIPLIED space (no dark halos at alpha edges)
 *   - overshoot guard: every output channel is clamped to the [min, max] of the surrounding 2×2 source texels,
 *     so the upscaler can never invent colour that the source did not contain
 *   - edge-normal unsharp mask: detail is boosted ACROSS the dominant luma gradient only (never along the edge),
 *     with gain capped at 0.48 like the CPU path
 * Returns null when WebGL2 is unavailable in the worker; the caller then uses the CPU path unchanged.
 */
(function () {
  let state = null;
  let unavailable = false;

  const VS = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const FS = `#version 300 es
precision highp float;
uniform highp sampler2D uSrc;
uniform vec2 uIn;
uniform float uSharpen;
uniform vec2 uOutSize;
out vec4 outColor;

vec4 px(ivec2 p) { return texelFetch(uSrc, clamp(p, ivec2(0), ivec2(uIn) - 1), 0); }
vec4 catmullRom(float t) {
  float t2 = t * t, t3 = t2 * t;
  return vec4(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2);
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  // UNPACK_FLIP_Y_WEBGL is false so texture row 0 is North (top of input bitmap), while WebGL
  // gl_FragCoord.y = 0 is South (bottom of output bitmap). Flip Y here so refined tiles stay
  // strictly North-up instead of inverting every tile upside-down across tile seams!
  vec2 p = (vec2(gl_FragCoord.x, uOutSize.y - gl_FragCoord.y) / uOutSize) * uIn - 0.5;
  ivec2 b = ivec2(floor(p));
  vec2 f = p - vec2(b);
  vec4 wx = catmullRom(f.x);
  vec4 wy = catmullRom(f.y);

  vec4 acc = vec4(0.0);
  vec4 lo = vec4(1e9);
  vec4 hi = vec4(-1e9);
  for (int j = -1; j <= 2; j++) {
    for (int i = -1; i <= 2; i++) {
      vec4 s = px(b + ivec2(i, j));
      acc += s * (wx[i + 1] * wy[j + 1]);
      if (i >= 0 && i <= 1 && j >= 0 && j <= 1) { lo = min(lo, s); hi = max(hi, s); }
    }
  }

  vec4 p00 = px(b), p10 = px(b + ivec2(1, 0)), p01 = px(b + ivec2(0, 1)), p11 = px(b + ivec2(1, 1));
  float la = luma(p00.rgb), lb = luma(p10.rgb), lc = luma(p01.rgb), ld = luma(p11.rgb);
  float gx = abs((lb + ld) - (la + lc)) * 0.5;
  float gy = abs((lc + ld) - (la + lb)) * 0.5;
  float contrast = max(gx, gy);
  float gain = clamp(contrast * 2.3, 0.0, 0.48) * uSharpen;

  // Normal blur: across the dominant gradient (edge-directed), so edges sharpen without ringing along their length.
  vec4 normalBlur = gx > gy ? mix(p00, p10, f.x) : mix(p00, p01, f.y);
  vec4 sharp = acc + (acc - normalBlur) * gain;

  sharp.a = clamp(sharp.a, 0.0, 1.0);
  // Premultiplied clamp: colour cannot exceed alpha, and cannot leave the 2×2 source envelope.
  vec3 rgb = clamp(sharp.rgb, max(lo.rgb, vec3(0.0)), min(hi.rgb, vec3(sharp.a)));
  outColor = vec4(rgb, sharp.a);
}`;

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return null;
    return sh;
  }

  function ensure(outSize) {
    if (unavailable) return null;
    if (state && state.outSize === outSize) return state;
    if (typeof OffscreenCanvas === 'undefined') { unavailable = true; return null; }
    const canvas = new OffscreenCanvas(outSize, outSize);
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    if (!gl) { unavailable = true; return null; }
    const vs = compile(gl, gl.VERTEX_SHADER, VS);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FS);
    if (!vs || !fs) { unavailable = true; return null; }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { unavailable = true; return null; }
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.useProgram(prog);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    state = {
      outSize, inSizeAllocated: 0, canvas, gl, tex,
      uIn: gl.getUniformLocation(prog, 'uIn'),
      uSharpen: gl.getUniformLocation(prog, 'uSharpen'),
      uOutSize: gl.getUniformLocation(prog, 'uOutSize'),
    };
    return state;
  }

  /** Returns an upscaled ImageBitmap (2× the input) or null. Reuses VRAM via texSubImage2D for Pareto efficiency. */
  self.glRefineBitmap = function glRefineBitmap(bitmap, mode) {
    try {
      const inSize = bitmap.width;
      const st = ensure(inSize * 2);
      if (!st) return null;
      const gl = st.gl;
      gl.bindTexture(gl.TEXTURE_2D, st.tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      if (st.inSizeAllocated === inSize) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
        st.inSizeAllocated = inSize;
      }
      bitmap.close();
      gl.viewport(0, 0, st.outSize, st.outSize);
      gl.uniform2f(st.uIn, inSize, inSize);
      gl.uniform2f(st.uOutSize, st.outSize, st.outSize);
       const boost = mode === 'aerial720' ? 0.25 : mode === 'topo' ? 0.41 : mode === 'map' ? 0.43 : 0.34;
      gl.uniform1f(st.uSharpen, boost);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return st.canvas.transferToImageBitmap();
    } catch (e) {
      unavailable = true;
      return null;
    }
  };
})();
