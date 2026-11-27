(() => {
  'use strict';

  /* ============================================================================
     1. DIFFICULTY & PHYSICS CONFIGURATION (PURE 1-9 DIGITS ONLY)
     ============================================================================ */
  const MODE_CONFIG = {
    easy: {
      label: 'EASY',
      targetGivens: 43,      // ~4.8 clues per 3x3 box
      maxPerBox: 6,
      trials: 3,
      maxMistakes: 5,
      hints: 3,
      gravity: 24,
      restitution: 0.34,
      tiltGain: 0.004,       // Very gentle tilt
      springK: 20.0,         // Overdamped stable board
      dampingC: 8.6,
      swayAmp: 0.0,
      swayFreqX: 0.7,
      swayFreqZ: 0.5,
      maxTiltRad: 0.06,
      waveAmp: 0.16
    },
    medium: {
      label: 'MEDIUM',
      targetGivens: 32,      // ~3.5 clues per 3x3 box
      maxPerBox: 5,
      trials: 8,
      maxMistakes: 4,
      hints: 2,
      gravity: 28,
      restitution: 0.42,
      tiltGain: 0.011,       // Responsive center-of-mass tilt
      springK: 14.0,         // Critically damped
      dampingC: 5.2,
      swayAmp: 0.09,         // Subtle harmonic drift
      swayFreqX: 0.82,
      swayFreqZ: 0.61,
      maxTiltRad: 0.11,
      waveAmp: 0.28
    },
    hard: {
      label: 'HARD',
      targetGivens: 24,      // ~2.6 clues per 3x3 box (tricky combinations)
      maxPerBox: 4,
      trials: 16,            // Picks highest-entropy, trickiest unique board
      maxMistakes: 3,
      hints: 1,
      gravity: 34,
      restitution: 0.50,
      tiltGain: 0.019,       // Pronounced gravitational torque
      springK: 11.0,         // Underdamped responsive gimbal
      dampingC: 3.6,
      swayAmp: 0.26,         // Gyroscopic coupled sway
      swayFreqX: 1.08,
      swayFreqZ: 0.79,
      maxTiltRad: 0.16,
      waveAmp: 0.42
    }
  };

  /* ============================================================================
     2. PROCEDURAL WEB AUDIO ENGINE
     ============================================================================ */
  class SoundFX {
    constructor() {
      this.ctx = null;
      this.enabled = true;
    }

    init() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    }

    playTone(freq, duration, type = 'sine', volume = 0.075, delay = 0) {
      if (!this.enabled) return;
      this.init();
      if (!this.ctx) return;
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    select() { this.playTone(540, 0.055, 'triangle', 0.04); }
    note()   { this.playTone(700, 0.05, 'sine', 0.032); }
    erase()  { this.playTone(310, 0.07, 'sine', 0.04); }

    place(digit) {
      this.playTone(145, 0.08, 'sine', 0.065);
      const scale = [392, 440, 493.88, 523.25, 587.33, 659.25, 698.46, 783.99, 880];
      this.playTone(scale[(digit - 1) % 9], 0.15, 'triangle', 0.07, 0.018);
    }

    error() {
      this.playTone(180, 0.2, 'sawtooth', 0.055);
      this.playTone(142, 0.25, 'sawtooth', 0.048, 0.055);
    }

    reveal() {
      [440, 554.37, 659.25, 880].forEach((f, i) => {
        this.playTone(f, 0.2, 'triangle', 0.06, i * 0.05);
      });
    }

    unitClear() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        this.playTone(f, 0.22, 'triangle', 0.065, i * 0.055);
      });
    }

    win() {
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
        this.playTone(f, 0.36, 'triangle', 0.08, i * 0.085);
      });
    }
  }

  const sfx = new SoundFX();

  /* ============================================================================
     3. HIGH-SPEED BITMASK SUDOKU GENERATOR, LOGIC GRADER & ENTROPY ENGINE
     ============================================================================ */
  const FULL_MASK = 0x1ff; // bits 0..8 represent digits 1..9

  function popcount(x) {
    let c = 0;
    while (x) { x &= x - 1; c++; }
    return c;
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function boxIndex(r, c) {
    return ((r / 3) | 0) * 3 + ((c / 3) | 0);
  }

  function buildMasks(grid) {
    const rowM = new Int32Array(9);
    const colM = new Int32Array(9);
    const boxM = new Int32Array(9);
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const v = grid[r][c];
        if (v > 0) {
          const bit = 1 << (v - 1);
          rowM[r] |= bit;
          colM[c] |= bit;
          boxM[boxIndex(r, c)] |= bit;
        }
      }
    }
    return { rowM, colM, boxM };
  }

  function fillSolvedGrid(grid, rowM, colM, boxM) {
    let bestR = -1, bestC = -1, bestMask = 0, bestCount = 10;
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (grid[r][c] === 0) {
          const b = boxIndex(r, c);
          const avail = FULL_MASK & ~(rowM[r] | colM[c] | boxM[b]);
          const cnt = popcount(avail);
          if (cnt === 0) return false;
          if (cnt < bestCount) {
            bestCount = cnt; bestR = r; bestC = c; bestMask = avail;
            if (cnt === 1) break;
          }
        }
      }
      if (bestCount === 1) break;
    }
    if (bestR === -1) return true;

    const digits = [];
    for (let d = 1; d <= 9; d++) {
      if (bestMask & (1 << (d - 1))) digits.push(d);
    }
    shuffle(digits);

    const b = boxIndex(bestR, bestC);
    for (const d of digits) {
      const bit = 1 << (d - 1);
      grid[bestR][bestC] = d;
      rowM[bestR] |= bit; colM[bestC] |= bit; boxM[b] |= bit;
      if (fillSolvedGrid(grid, rowM, colM, boxM)) return true;
      grid[bestR][bestC] = 0;
      rowM[bestR] ^= bit; colM[bestC] ^= bit; boxM[b] ^= bit;
    }
    return false;
  }

  // Fast MRV Bitmask Solution Counter (returns 0, 1, or 2; also tracks search nodes)
  function countSolutions(grid, limit = 2) {
    const { rowM, colM, boxM } = buildMasks(grid);
    let solutions = 0;
    let nodes = 0;

    function dfs() {
      nodes++;
      let bestR = -1, bestC = -1, bestMask = 0, bestCount = 10;
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
          if (grid[r][c] === 0) {
            const b = boxIndex(r, c);
            const avail = FULL_MASK & ~(rowM[r] | colM[c] | boxM[b]);
            const cnt = popcount(avail);
            if (cnt === 0) return;
            if (cnt < bestCount) {
              bestCount = cnt; bestR = r; bestC = c; bestMask = avail;
              if (cnt === 1) break;
            }
          }
        }
        if (bestCount === 1) break;
      }

      if (bestR === -1) {
        solutions++;
        return;
      }

      const b = boxIndex(bestR, bestC);
      let m = bestMask;
      while (m) {
        const bit = m & -m;
        m ^= bit;
        const d = Math.clz32(bit) ^ 31; // 0..8
        grid[bestR][bestC] = d + 1;
        rowM[bestR] |= bit; colM[bestC] |= bit; boxM[b] |= bit;
        dfs();
        grid[bestR][bestC] = 0;
        rowM[bestR] ^= bit; colM[bestC] ^= bit; boxM[b] ^= bit;
        if (solutions >= limit) return;
      }
    }

    dfs();
    return { solutions, nodes };
  }

  // Mathematical Shannon Entropy of empty-cell candidate sets: H = Σ log2(|C_rc|)
  function computeCandidateEntropy(puzzle) {
    const { rowM, colM, boxM } = buildMasks(puzzle);
    let entropy = 0;
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (puzzle[r][c] === 0) {
          const avail = FULL_MASK & ~(rowM[r] | colM[c] | boxM[boxIndex(r, c)]);
          const k = popcount(avail);
          if (k > 1) entropy += Math.log2(k);
        }
      }
    }
    return entropy;
  }

  // Human-Logic Deduction Grader:
  // Evaluates Naked Singles, Hidden Singles, Locked Candidates (Pointing), Naked Pairs,
  // and Residual Branching Complexity to identify truly tricky puzzles.
  function gradePuzzle(puzzle) {
    const grid = puzzle.map(row => row.slice());
    const cands = Array.from({ length: 9 }, () => new Int32Array(9));

    const { rowM, colM, boxM } = buildMasks(grid);
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (grid[r][c] === 0) {
          cands[r][c] = FULL_MASK & ~(rowM[r] | colM[c] | boxM[boxIndex(r, c)]);
        }
      }
    }

    function assign(r, c, d) {
      grid[r][c] = d;
      cands[r][c] = 0;
      const bit = ~(1 << (d - 1));
      const br = ((r / 3) | 0) * 3;
      const bc = ((c / 3) | 0) * 3;
      for (let i = 0; i < 9; i++) {
        cands[r][i] &= bit;
        cands[i][c] &= bit;
      }
      for (let dr = 0; dr < 3; dr++) {
        for (let dc = 0; dc < 3; dc++) {
          cands[br + dr][bc + dc] &= bit;
        }
      }
    }

    let score = 0;
    let advancedSteps = 0;
    let progress = true;

    while (progress) {
      progress = false;

      // 1) Naked Singles (weight 1)
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
          if (grid[r][c] === 0 && popcount(cands[r][c]) === 1) {
            const d = (Math.clz32(cands[r][c]) ^ 31) + 1;
            assign(r, c, d);
            score += 1;
            progress = true;
          }
        }
      }
      if (progress) continue;

      // 2) Hidden Singles in rows, cols, boxes (weight 4)
      for (let unitType = 0; unitType < 3 && !progress; unitType++) {
        for (let u = 0; u < 9 && !progress; u++) {
          for (let d = 1; d <= 9; d++) {
            const bit = 1 << (d - 1);
            let hitR = -1, hitC = -1, count = 0;
            for (let k = 0; k < 9; k++) {
              let r, c;
              if (unitType === 0) { r = u; c = k; }
              else if (unitType === 1) { r = k; c = u; }
              else { r = ((u / 3) | 0) * 3 + ((k / 3) | 0); c = (u % 3) * 3 + (k % 3); }
              if (cands[r][c] & bit) {
                hitR = r; hitC = c; count++;
                if (count > 1) break;
              }
            }
            if (count === 1) {
              assign(hitR, hitC, d);
              score += 4;
              progress = true;
              break;
            }
          }
        }
      }
      if (progress) continue;

      // 3) Locked Candidates / Pointing Pairs (weight 14)
      for (let b = 0; b < 9 && !progress; b++) {
        const br = ((b / 3) | 0) * 3;
        const bc = (b % 3) * 3;
        for (let d = 1; d <= 9; d++) {
          const bit = 1 << (d - 1);
          let rowsMask = 0, colsMask = 0, cnt = 0;
          for (let dr = 0; dr < 3; dr++) {
            for (let dc = 0; dc < 3; dc++) {
              if (cands[br + dr][bc + dc] & bit) {
                rowsMask |= (1 << (br + dr));
                colsMask |= (1 << (bc + dc));
                cnt++;
              }
            }
          }
          if (cnt >= 2) {
            if (popcount(rowsMask) === 1) {
              const targetR = Math.clz32(rowsMask) ^ 31;
              for (let c = 0; c < 9; c++) {
                if (c < bc || c >= bc + 3) {
                  if (cands[targetR][c] & bit) {
                    cands[targetR][c] &= ~bit;
                    score += 14;
                    advancedSteps++;
                    progress = true;
                  }
                }
              }
            }
            if (!progress && popcount(colsMask) === 1) {
              const targetC = Math.clz32(colsMask) ^ 31;
              for (let r = 0; r < 9; r++) {
                if (r < br || r >= br + 3) {
                  if (cands[r][targetC] & bit) {
                    cands[r][targetC] &= ~bit;
                    score += 14;
                    advancedSteps++;
                    progress = true;
                  }
                }
              }
            }
          }
        }
      }
      if (progress) continue;

      // 4) Naked Pairs in rows & columns (weight 20)
      for (let type = 0; type < 2 && !progress; type++) {
        for (let u = 0; u < 9 && !progress; u++) {
          const pairCells = [];
          for (let k = 0; k < 9; k++) {
            const r = type === 0 ? u : k;
            const c = type === 0 ? k : u;
            if (popcount(cands[r][c]) === 2) pairCells.push([r, c, cands[r][c]]);
          }
          for (let i = 0; i < pairCells.length; i++) {
            for (let j = i + 1; j < pairCells.length; j++) {
              if (pairCells[i][2] === pairCells[j][2]) {
                const pairMask = pairCells[i][2];
                for (let k = 0; k < 9; k++) {
                  const r = type === 0 ? u : k;
                  const c = type === 0 ? k : u;
                  const isSelf = (r === pairCells[i][0] && c === pairCells[i][1]) ||
                                 (r === pairCells[j][0] && c === pairCells[j][1]);
                  if (!isSelf && (cands[r][c] & pairMask)) {
                    cands[r][c] &= ~pairMask;
                    score += 20;
                    advancedSteps++;
                    progress = true;
                  }
                }
              }
            }
          }
        }
      }
    }

    // Count unsolved cells requiring deeper chains / X-Wings / bifurcation
    let unsolved = 0;
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (grid[r][c] === 0) unsolved++;
      }
    }

    const searchStats = countSolutions(grid, 2);
    const entropy = computeCandidateEntropy(puzzle);
    const totalScore = score + unsolved * 18 + searchStats.nodes * 4 + entropy * 1.4;

    return { totalScore, entropy, unsolved, advancedSteps, nodes: searchStats.nodes };
  }

  function digUniquePuzzle(cfg) {
    const solution = Array.from({ length: 9 }, () => Array(9).fill(0));
    fillSolvedGrid(solution, new Int32Array(9), new Int32Array(9), new Int32Array(9));

    const puzzle = solution.map(row => row.slice());
    const boxCounts = new Int32Array(9).fill(9);
    const indices = shuffle(Array.from({ length: 81 }, (_, i) => i));
    let remaining = 81;

    // Pass 1: Dig toward targetGivens while keeping balanced box clue density
    for (const idx of indices) {
      if (remaining <= cfg.targetGivens) break;
      const r = (idx / 9) | 0;
      const c = idx % 9;
      const b = boxIndex(r, c);
      if (boxCounts[b] <= 1) continue; // keep at least 1 clue per box for visual balance

      const backup = puzzle[r][c];
      puzzle[r][c] = 0;
      const copy = puzzle.map(row => row.slice());
      if (countSolutions(copy, 2).solutions !== 1) {
        puzzle[r][c] = backup;
      } else {
        remaining--;
        boxCounts[b]--;
      }
    }

    // Pass 2 (for Hard/Medium): Trim boxes exceeding maxPerBox if still unique
    if (remaining > cfg.targetGivens) {
      for (const idx of shuffle(indices.slice())) {
        if (remaining <= cfg.targetGivens) break;
        const r = (idx / 9) | 0;
        const c = idx % 9;
        if (puzzle[r][c] === 0) continue;
        const b = boxIndex(r, c);
        if (boxCounts[b] <= 2) continue;

        const backup = puzzle[r][c];
        puzzle[r][c] = 0;
        const copy = puzzle.map(row => row.slice());
        if (countSolutions(copy, 2).solutions !== 1) {
          puzzle[r][c] = backup;
        } else {
          remaining--;
          boxCounts[b]--;
        }
      }
    }

    const grade = gradePuzzle(puzzle);
    const signature = puzzle.flat().join('');
    return { puzzle, solution, grade, remaining, signature };
  }

  function generateRankedSudoku(mode, previousSignature) {
    const cfg = MODE_CONFIG[mode];
    let best = null;

    for (let t = 0; t < cfg.trials; t++) {
      const cand = digUniquePuzzle(cfg);
      if (cand.signature === previousSignature) continue;

      if (!best) {
        best = cand;
        continue;
      }

      if (mode === 'easy') {
        // Prefer clean, low-branching single-deduction puzzles
        if (cand.grade.unsolved < best.grade.unsolved ||
            (cand.grade.unsolved === best.grade.unsolved && cand.grade.totalScore < best.grade.totalScore)) {
          best = cand;
        }
      } else if (mode === 'medium') {
        // Prefer mid-range logical deduction with pairs/pointing without extreme stalls
        const target = 190;
        if (Math.abs(cand.grade.totalScore - target) < Math.abs(best.grade.totalScore - target)) {
          best = cand;
        }
      } else {
        // HARD: Pick the trickiest, highest-entropy, lowest-clue unique puzzle
        if (cand.grade.totalScore > best.grade.totalScore) {
          best = cand;
        }
      }
    }

    return best || digUniquePuzzle(cfg);
  }

  /* ============================================================================
     4. GAME STATE
     ============================================================================ */
  const state = {
    mode: 'easy',
    cfg: MODE_CONFIG.easy,
    started: false,
    gameOver: false,
    lastSignature: '',
    solution: [],
    board: [],
    givens: [],
    errors: [],
    revealed: [],           // boolean 9x9 for cells revealed via "See Answer"
    notes: [],
    answerRevealed: false,
    savedBeforeAnswer: null,
    selected: { r: -1, c: -1 },
    notesMode: false,
    mistakes: 0,
    hintsLeft: 3,
    history: [],
    seconds: 0,
    timerId: null,
    entropy: 0,
    peakTorque: 0,
    cameraLocked: false
  };

  /* ============================================================================
     5. THREE.JS BRIGHT DAYLIGHT CERAMIC 3D SCENE & STUDIO LIGHTING
     ============================================================================ */
  const container = document.getElementById('canvas-container');
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeef4ff);
  scene.fog = new THREE.FogExp2(0xeef4ff, 0.011);

  const camera = new THREE.PerspectiveCamera(
    42,
    window.innerWidth / window.innerHeight,
    0.1,
    120
  );

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance'
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  // ----- Bright Studio 5-Light Rig -----
  const hemiLight = new THREE.HemisphereLight(0xffffff, 0xc7d9f8, 1.08);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfffaf0, 0.92);
  keyLight.position.set(10, 19, 12);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.width = 2048;
  keyLight.shadow.mapSize.height = 2048;
  keyLight.shadow.camera.near = 3;
  keyLight.shadow.camera.far = 45;
  keyLight.shadow.camera.left = -9.5;
  keyLight.shadow.camera.right = 9.5;
  keyLight.shadow.camera.top = 9.5;
  keyLight.shadow.camera.bottom = -9.5;
  keyLight.shadow.bias = -0.0004;
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.48);
  fillLight.position.set(-11, 10, -8);
  scene.add(fillLight);

  const rimLight = new THREE.PointLight(0x93c5fd, 0.65, 34, 1.5);
  rimLight.position.set(0, 8, -11);
  scene.add(rimLight);

  // Interactive hovering light over selected tile
  const cursorLight = new THREE.PointLight(0x3b82f6, 0.0, 4.8, 1.8);
  cursorLight.position.set(0, 1.8, 0);

  // ----- Clean Bright Studio Floor -----
  const floorGeo = new THREE.PlaneGeometry(85, 85);
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0xe8f0fe,
    roughness: 0.88,
    metalness: 0.04
  });
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.y = -2.1;
  floorMesh.receiveShadow = true;
  scene.add(floorMesh);

  // Subtle floating prism motes in daylight air
  const moteCount = 110;
  const motePos = new Float32Array(moteCount * 3);
  for (let i = 0; i < moteCount; i++) {
    motePos[i * 3] = (Math.random() - 0.5) * 40;
    motePos[i * 3 + 1] = Math.random() * 14 - 1.0;
    motePos[i * 3 + 2] = (Math.random() - 0.5) * 40;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({
    color: 0x93c5fd,
    size: 0.11,
    transparent: true,
    opacity: 0.55
  });
  const airMotes = new THREE.Points(moteGeo, moteMat);
  scene.add(airMotes);

  // ----- Board Gimbal Group -----
  const boardGroup = new THREE.Group();
  scene.add(boardGroup);
  boardGroup.add(cursorLight);

  const CELL_SIZE = 1.0;
  const CELL_GAP = 0.085;
  const BOX_EXTRA_GAP = 0.15;

  function cellCoord(index) {
    const boxIdx = (index / 3) | 0;
    return (index - 4) * (CELL_SIZE + CELL_GAP) + (boxIdx - 1) * BOX_EXTRA_GAP;
  }

  const BOARD_SPAN = Math.abs(cellCoord(8) - cellCoord(0)) + CELL_SIZE + 0.84;

  // Pearl-White Ceramic Pedestal Base
  const baseGeo = new THREE.BoxGeometry(BOARD_SPAN, 0.54, BOARD_SPAN);
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.32,
    metalness: 0.08
  });
  const baseMesh = new THREE.Mesh(baseGeo, baseMat);
  baseMesh.position.y = -0.32;
  baseMesh.receiveShadow = true;
  baseMesh.castShadow = true;
  boardGroup.add(baseMesh);

  // Satin Royal-Indigo Outer Bezel Frame
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x3b82f6,
    roughness: 0.28,
    metalness: 0.25
  });
  const frameThickness = 0.16;
  const frameH = 0.24;
  const halfSpan = BOARD_SPAN / 2;

  [
    [BOARD_SPAN + frameThickness, frameH, frameThickness, 0, -0.02, -halfSpan],
    [BOARD_SPAN + frameThickness, frameH, frameThickness, 0, -0.02, halfSpan],
    [frameThickness, frameH, BOARD_SPAN, -halfSpan, -0.02, 0],
    [frameThickness, frameH, BOARD_SPAN, halfSpan, -0.02, 0]
  ].forEach(([w, h, d, x, y, z]) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), frameMat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    boardGroup.add(m);
  });

  // Crisp Royal-Blue 3x3 Subgrid Dividers
  const dividerMat = new THREE.MeshStandardMaterial({
    color: 0x2563eb,
    roughness: 0.25,
    metalness: 0.2
  });
  const divPositions = [
    (cellCoord(2) + cellCoord(3)) / 2,
    (cellCoord(5) + cellCoord(6)) / 2
  ];
  const innerLen = BOARD_SPAN - 0.34;
  divPositions.forEach(pos => {
    const barZ = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.14, innerLen), dividerMat);
    barZ.position.set(pos, 0.01, 0);
    boardGroup.add(barZ);

    const barX = new THREE.Mesh(new THREE.BoxGeometry(innerLen, 0.14, 0.09), dividerMat);
    barX.position.set(0, 0.01, pos);
    boardGroup.add(barX);
  });

  // ----- 81 Ceramic 3D Tiles -----
  const cellObjects = [];
  const cellMeshes = [];
  const tileGeo = new THREE.BoxGeometry(CELL_SIZE, 0.26, CELL_SIZE);
  const TILE_REST_Y = 0.13;

  const sideMatTemplate = new THREE.MeshStandardMaterial({
    color: 0xdbeafe,
    roughness: 0.35,
    metalness: 0.08
  });

  for (let r = 0; r < 9; r++) {
    cellObjects[r] = [];
    for (let c = 0; c < 9; c++) {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext('2d');
      const texture = new THREE.CanvasTexture(canvas);
      texture.encoding = THREE.sRGBEncoding;
      texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

      const topMat = new THREE.MeshStandardMaterial({
        map: texture,
        roughness: 0.26,
        metalness: 0.05
      });

      const sideMat = sideMatTemplate.clone();
      const mesh = new THREE.Mesh(tileGeo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
      const x = cellCoord(c);
      const z = cellCoord(r);
      mesh.position.set(x, TILE_REST_Y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = { r, c };

      boardGroup.add(mesh);
      cellMeshes.push(mesh);

      cellObjects[r][c] = {
        r, c, x, z,
        mesh, canvas, ctx, texture, topMat, sideMat,
        yOffset: 0,
        vy: 0,
        dropping: false,
        dirty: true
      };
    }
  }

  // ----- Burst Particle Pool -----
  const sparkPool = [];
  const sparkGeo = new THREE.OctahedronGeometry(0.08, 0);

  function spawnSparks(localX, localZ, colorHex, count = 14) {
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 0.35,
        transparent: true,
        opacity: 1
      });
      const mesh = new THREE.Mesh(sparkGeo, mat);
      mesh.position.set(localX, TILE_REST_Y + 0.25, localZ);
      const angle = Math.random() * Math.PI * 2;
      const speed = 1.5 + Math.random() * 2.6;
      boardGroup.add(mesh);
      sparkPool.push({
        mesh,
        vx: Math.cos(angle) * speed,
        vy: 3.1 + Math.random() * 3.2,
        vz: Math.sin(angle) * speed,
        life: 0.65 + Math.random() * 0.32,
        maxLife: 0.97
      });
    }
  }

  /* ============================================================================
     6. CRISP CERAMIC-WHITE TILE TEXTURE RENDERING
     ============================================================================ */
  function drawCellTexture(r, c) {
    const obj = cellObjects[r][c];
    const { ctx, canvas } = obj;
    const W = canvas.width;
    const H = canvas.height;

    const val = state.board[r][c];
    const isGiven = state.givens[r][c];
    const isErr = state.errors[r][c];
    const isRev = state.revealed[r][c];
    const notes = state.notes[r][c];

    const sel = state.selected;
    const isSelected = sel.r === r && sel.c === c;
    const isPeer = sel.r !== -1 && !isSelected && (
      sel.r === r || sel.c === c ||
      (((sel.r / 3) | 0) === ((r / 3) | 0) && ((sel.c / 3) | 0) === ((c / 3) | 0))
    );
    const selVal = sel.r !== -1 ? state.board[sel.r][sel.c] : 0;
    const isSameNum = !isSelected && selVal > 0 && val === selVal;

    // Alternating bright white & soft glacier-blue 3x3 blocks
    const isEvenBox = (((r / 3) | 0) + ((c / 3) | 0)) % 2 === 0;
    let bg = isEvenBox ? '#ffffff' : '#f1f6ff';
    let border = '#cbd5e1';
    let sideColor = isEvenBox ? 0xe2e8f0 : 0xdbeafe;

    if (isGiven) {
      bg = isEvenBox ? '#f8fafc' : '#eaf1fe';
    }
    if (isPeer) {
      bg = '#e0ecff';
      border = '#93c5fd';
      sideColor = 0xbfdbfe;
    }
    if (isSameNum) {
      bg = '#fef3c7';
      border = '#f59e0b';
      sideColor = 0xfde68a;
    }
    if (isRev) {
      bg = '#ecfdf5';
      border = '#34d399';
      sideColor = 0xa7f3d0;
    }
    if (isSelected) {
      bg = '#dbeafe';
      border = '#2563eb';
      sideColor = 0x60a5fa;
    }
    if (isErr) {
      bg = '#fff1f2';
      border = '#f43f5e';
      sideColor = 0xfda4af;
    }

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Subtle ceramic sheen gradient
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, 'rgba(255,255,255,0.65)');
    grad.addColorStop(1, 'rgba(37,99,235,0.04)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Crisp beveled frame
    ctx.strokeStyle = border;
    ctx.lineWidth = isSelected ? 14 : 6;
    ctx.strokeRect(8, 8, W - 16, H - 16);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (val > 0) {
      ctx.font = `800 134px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      if (isErr) {
        ctx.fillStyle = '#e11d48';
      } else if (isRev) {
        ctx.fillStyle = '#059669';
      } else if (isGiven) {
        ctx.fillStyle = '#0f172a';
      } else {
        ctx.fillStyle = '#2563eb';
      }
      ctx.fillText(String(val), W / 2, H / 2 + 6);
    } else if (notes.size > 0) {
      ctx.font = `700 44px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.fillStyle = '#64748b';
      for (let n = 1; n <= 9; n++) {
        if (!notes.has(n)) continue;
        const nr = ((n - 1) / 3) | 0;
        const nc = (n - 1) % 3;
        ctx.fillText(String(n), 52 + nc * 76, 54 + nr * 76);
      }
    }

    obj.sideMat.color.setHex(sideColor);
    obj.texture.needsUpdate = true;
    obj.dirty = false;
  }

  function markAllDirty() {
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        cellObjects[r][c].dirty = true;
      }
    }
  }

  /* ============================================================================
     7. REAL-TIME PHYSICS ENGINE (TORQUE, GRAVITY, ELASTIC WAVE)
     ============================================================================ */
  const physics = {
    rotX: 0,
    rotZ: 0,
    omegaX: 0,
    omegaZ: 0,
    inertia: 1.65,
    torqueMag: 0,
    elapsed: 0,
    waves: []
  };

  function triggerWave(r, c, amp, speed = 13.0) {
    const obj = cellObjects[r][c];
    physics.waves.push({
      ox: obj.x,
      oz: obj.z,
      startTime: physics.elapsed,
      amp,
      k: 1.35,
      w: speed,
      alpha: 0.18,
      beta: 2.3
    });
  }

  function applyBoardImpulse(r, c, strength) {
    const obj = cellObjects[r][c];
    physics.omegaX += (obj.z * strength) / physics.inertia;
    physics.omegaZ -= (obj.x * strength) / physics.inertia;
  }

  function dropTile(r, c, height = 2.0) {
    const obj = cellObjects[r][c];
    obj.yOffset = height;
    obj.vy = 0;
    obj.dropping = true;
  }

  function stepPhysics(dt) {
    const cfg = state.cfg;
    physics.elapsed += dt;

    // 1) Center-of-mass gravitational torque: τ = Σ m_i (r_i × g_eff)
    let tauX = 0;
    let tauZ = 0;
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const val = state.board[r][c];
        if (val > 0) {
          const mass = 0.45 + 0.14 * val;
          const obj = cellObjects[r][c];
          tauX += mass * obj.z * cfg.tiltGain;
          tauZ -= mass * obj.x * cfg.tiltGain;
        }
      }
    }

    // 2) Coupled gyroscopic harmonic sway on Medium & Hard
    if (cfg.swayAmp > 0 && state.started && !state.gameOver && !state.answerRevealed) {
      tauX += cfg.swayAmp * Math.sin(cfg.swayFreqX * physics.elapsed);
      tauZ += cfg.swayAmp * Math.cos(cfg.swayFreqZ * physics.elapsed);
    }

    physics.torqueMag = Math.hypot(tauX, tauZ);
    if (physics.torqueMag > state.peakTorque) state.peakTorque = physics.torqueMag;

    // 3) Rotational spring-damper ODE: α = (τ - kθ - cω) / I
    const alphaX = (tauX - cfg.springK * physics.rotX - cfg.dampingC * physics.omegaX) / physics.inertia;
    const alphaZ = (tauZ - cfg.springK * physics.rotZ - cfg.dampingC * physics.omegaZ) / physics.inertia;

    physics.omegaX += alphaX * dt;
    physics.omegaZ += alphaZ * dt;
    physics.rotX = THREE.MathUtils.clamp(physics.rotX + physics.omegaX * dt, -cfg.maxTiltRad, cfg.maxTiltRad);
    physics.rotZ = THREE.MathUtils.clamp(physics.rotZ + physics.omegaZ * dt, -cfg.maxTiltRad, cfg.maxTiltRad);

    boardGroup.rotation.x = physics.rotX;
    boardGroup.rotation.z = physics.rotZ;

    // 4) Prune expired waves
    for (let i = physics.waves.length - 1; i >= 0; i--) {
      if (physics.elapsed - physics.waves[i].startTime > 2.2) {
        physics.waves.splice(i, 1);
      }
    }

    // 5) Per-tile gravity drop + damped radial wave displacement
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const obj = cellObjects[r][c];
        if (obj.dirty) drawCellTexture(r, c);

        if (obj.dropping) {
          obj.vy -= cfg.gravity * dt;
          obj.yOffset += obj.vy * dt;
          if (obj.yOffset <= 0) {
            obj.yOffset = 0;
            if (Math.abs(obj.vy) > 1.8) {
              applyBoardImpulse(r, c, Math.abs(obj.vy) * 0.028);
              obj.vy = -obj.vy * cfg.restitution;
            } else {
              obj.vy = 0;
              obj.dropping = false;
            }
          }
        }

        let waveY = 0;
        for (let wIdx = 0; wIdx < physics.waves.length; wIdx++) {
          const w = physics.waves[wIdx];
          const age = physics.elapsed - w.startTime;
          const dist = Math.hypot(obj.x - w.ox, obj.z - w.oz);
          const front = (w.w / w.k) * age;
          if (dist <= front + 1.2) {
            waveY += w.amp * Math.exp(-w.alpha * dist - w.beta * age) * Math.cos(w.k * dist - w.w * age);
          }
        }

        const hoverLift = (state.selected.r === r && state.selected.c === c) ? 0.09 : 0;
        obj.mesh.position.y = TILE_REST_Y + obj.yOffset + waveY + hoverLift;
      }
    }

    // 6) Interactive cursor light
    if (state.selected.r !== -1) {
      const selObj = cellObjects[state.selected.r][state.selected.c];
      cursorLight.position.x += (selObj.x - cursorLight.position.x) * Math.min(1, dt * 14);
      cursorLight.position.z += (selObj.z - cursorLight.position.z) * Math.min(1, dt * 14);
      cursorLight.intensity += (0.85 - cursorLight.intensity) * Math.min(1, dt * 10);
    } else {
      cursorLight.intensity *= Math.max(0, 1 - dt * 8);
    }

    // 7) Spark particles under gravity
    for (let i = sparkPool.length - 1; i >= 0; i--) {
      const p = sparkPool[i];
      p.life -= dt;
      if (p.life <= 0) {
        boardGroup.remove(p.mesh);
        p.mesh.material.dispose();
        sparkPool.splice(i, 1);
        continue;
      }
      p.vy -= 14.0 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.x += 5 * dt;
      p.mesh.rotation.y += 4 * dt;
      p.mesh.material.opacity = Math.max(0, p.life / p.maxLife);
    }

    airMotes.rotation.y += dt * 0.014;
  }

  /* ============================================================================
     8. RESPONSIVE ORBIT & PINCH-ZOOM CAMERA (PC + MOBILE)
     ============================================================================ */
  const camState = {
    theta: 0.0,
    phi: 0.54,
    radius: 17.5,
    targetTheta: 0.0,
    targetPhi: 0.54,
    targetRadius: 17.5,
    minRadius: 9.5,
    maxRadius: 30.0
  };

  function computeOptimalDistance() {
    const aspect = window.innerWidth / window.innerHeight;
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const boardRadius = BOARD_SPAN * 0.62;
    const verticalFill = aspect < 0.85 ? 0.61 : 0.72;
    const distV = boardRadius / (Math.sin(vFov / 2) * verticalFill);
    const distH = boardRadius / (Math.sin(hFov / 2) * 0.88);
    return THREE.MathUtils.clamp(Math.max(distV, distH), 12.5, 27.5);
  }

  function resetCamera(instant = false) {
    const isPortrait = window.innerHeight > window.innerWidth;
    camState.targetTheta = 0.0;
    camState.targetPhi = isPortrait ? 0.40 : 0.54;
    camState.targetRadius = computeOptimalDistance();
    if (instant) {
      camState.theta = camState.targetTheta;
      camState.phi = camState.targetPhi;
      camState.radius = camState.targetRadius;
    }
  }

  function updateCamera(dt) {
    const smooth = Math.min(1, dt * 10);
    camState.theta += (camState.targetTheta - camState.theta) * smooth;
    camState.phi += (camState.targetPhi - camState.phi) * smooth;
    camState.radius += (camState.targetRadius - camState.radius) * smooth;

    const sinPhi = Math.sin(camState.phi);
    const x = camState.radius * sinPhi * Math.sin(camState.theta);
    const y = camState.radius * Math.cos(camState.phi);
    const z = camState.radius * sinPhi * Math.cos(camState.theta);

    const lookOffsetZ = window.innerHeight > window.innerWidth ? 0.55 : 0.42;
    camera.position.set(x, y, z + lookOffsetZ);
    camera.lookAt(0, 0, lookOffsetZ);
  }

  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  const activePointers = new Map();
  let dragStart = null;
  let totalMove = 0;
  let lastPinchDist = null;

  function pickCellAt(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);
    const hits = raycaster.intersectObjects(cellMeshes, false);
    if (hits.length > 0) {
      const { r, c } = hits[0].object.userData;
      selectCell(r, c);
    }
  }

  const domCanvas = renderer.domElement;

  domCanvas.addEventListener('pointerdown', (e) => {
    domCanvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 1) {
      dragStart = { x: e.clientX, y: e.clientY };
      totalMove = 0;
      lastPinchDist = null;
    } else if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      totalMove = 999;
    }
  });

  domCanvas.addEventListener('pointermove', (e) => {
    if (!activePointers.has(e.pointerId)) return;
    const prev = activePointers.get(e.pointerId);
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (lastPinchDist !== null) {
        camState.targetRadius = THREE.MathUtils.clamp(
          camState.targetRadius + (lastPinchDist - dist) * 0.04,
          camState.minRadius,
          camState.maxRadius
        );
      }
      lastPinchDist = dist;
      return;
    }

    totalMove += Math.hypot(dx, dy);
    if (!state.cameraLocked && dragStart && totalMove > 4) {
      camState.targetTheta -= dx * 0.0065;
      camState.targetPhi = THREE.MathUtils.clamp(camState.targetPhi - dy * 0.0065, 0.12, 1.18);
    }
  });

  function onPointerUp(e) {
    if (activePointers.has(e.pointerId)) {
      if (activePointers.size === 1 && totalMove < 9 && state.started) {
        pickCellAt(e.clientX, e.clientY);
      }
      activePointers.delete(e.pointerId);
    }
    if (activePointers.size < 2) lastPinchDist = null;
    if (activePointers.size === 0) dragStart = null;
  }

  domCanvas.addEventListener('pointerup', onPointerUp);
  domCanvas.addEventListener('pointercancel', onPointerUp);

  domCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    camState.targetRadius = THREE.MathUtils.clamp(
      camState.targetRadius + e.deltaY * 0.012,
      camState.minRadius,
      camState.maxRadius
    );
  }, { passive: false });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    camState.targetRadius = computeOptimalDistance();
  });

  /* ============================================================================
     9. CORE GAMEPLAY, FRESH RESTART & FULL ANSWER REVEAL
     ============================================================================ */
  const hudModeLabel = document.getElementById('hud-mode-label');
  const btnModeOpen = document.getElementById('btn-mode-open');
  const hudTimer = document.getElementById('hud-timer');
  const hudMistakes = document.getElementById('hud-mistakes');
  const hudEntropy = document.getElementById('hud-entropy');
  const hudTorque = document.getElementById('hud-torque');
  const toastEl = document.getElementById('toast');
  const notesBadge = document.getElementById('notes-badge');
  const btnNotes = document.getElementById('btn-notes');
  const hintsLeftEl = document.getElementById('hints-left');
  const btnAnswer = document.getElementById('btn-answer');
  const answerBtnLabel = document.getElementById('answer-btn-label');
  const answerBanner = document.getElementById('answer-banner');
  const modeModal = document.getElementById('mode-modal');
  const btnModeClose = document.getElementById('btn-mode-close');
  const endModal = document.getElementById('end-modal');

  let toastTimer = null;
  function showToast(msg, type = 'info') {
    toastEl.textContent = msg;
    toastEl.className = `toast ${type}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 1900);
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  }

  function updateNumpadCounts() {
    const counts = Array(10).fill(0);
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const v = state.board[r][c];
        if (v > 0 && !state.errors[r][c]) counts[v]++;
      }
    }
    for (let n = 1; n <= 9; n++) {
      const rem = Math.max(0, 9 - counts[n]);
      const remEl = document.getElementById(`rem-${n}`);
      const btn = document.querySelector(`.num-btn[data-num="${n}"]`);
      if (remEl) remEl.textContent = rem;
      if (btn) btn.classList.toggle('completed', rem === 0 || state.answerRevealed);
    }
  }

  function updateHUD() {
    hudModeLabel.textContent = state.cfg.label;
    btnModeOpen.className = `pill-btn mode-pill ${state.mode}`;
    hudMistakes.textContent = `${Math.max(0, state.cfg.maxMistakes - state.mistakes)} / ${state.cfg.maxMistakes}`;
    hudEntropy.textContent = `${state.entropy.toFixed(1)} b`;
    hintsLeftEl.textContent = state.hintsLeft;
    notesBadge.textContent = state.notesMode ? 'ON' : 'OFF';
    btnNotes.classList.toggle('active', state.notesMode);
    btnAnswer.classList.toggle('revealed', state.answerRevealed);
    answerBtnLabel.textContent = state.answerRevealed ? 'Hide' : 'Answer';
    answerBanner.classList.toggle('hidden', !state.answerRevealed);
    updateNumpadCounts();
  }

  function startNewGame(mode) {
    state.mode = mode;
    state.cfg = MODE_CONFIG[mode];
    state.started = true;
    state.gameOver = false;
    state.answerRevealed = false;
    state.savedBeforeAnswer = null;
    state.mistakes = 0;
    state.hintsLeft = state.cfg.hints;
    state.history = [];
    state.seconds = 0;
    state.peakTorque = 0;
    state.selected = { r: -1, c: -1 };
    state.notesMode = false;

    // Always generates a brand-new, verified unique Sudoku distinct from the previous one
    const generated = generateRankedSudoku(mode, state.lastSignature);
    state.lastSignature = generated.signature;
    state.solution = generated.solution;
    state.entropy = generated.grade.entropy;

    state.board = generated.puzzle.map(row => row.slice());
    state.givens = generated.puzzle.map(row => row.map(v => v !== 0));
    state.errors = Array.from({ length: 9 }, () => Array(9).fill(false));
    state.revealed = Array.from({ length: 9 }, () => Array(9).fill(false));
    state.notes = Array.from({ length: 9 }, () => Array.from({ length: 9 }, () => new Set()));

    // Reset physics & animate fresh tile drop cascade
    physics.rotX = 0;
    physics.rotZ = 0;
    physics.omegaX = 0;
    physics.omegaZ = 0;
    physics.waves = [];

    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const obj = cellObjects[r][c];
        obj.yOffset = state.givens[r][c] ? 1.3 + (r + c) * 0.12 : 0;
        obj.vy = 0;
        obj.dropping = state.givens[r][c];
      }
    }

    markAllDirty();
    updateHUD();
    hudTimer.textContent = '00:00';

    clearInterval(state.timerId);
    state.timerId = setInterval(() => {
      if (state.started && !state.gameOver && !state.answerRevealed && modeModal.classList.contains('hidden')) {
        state.seconds++;
        hudTimer.textContent = formatTime(state.seconds);
      }
    }, 1000);

    modeModal.classList.add('hidden');
    endModal.classList.add('hidden');
    btnModeClose.classList.remove('hidden');
    resetCamera(false);
    showToast(`New ${state.cfg.label} Puzzle (${generated.remaining} clues)`, 'info');
  }

  function toggleSeeAnswer(forceReveal = false) {
    if (!state.started) return;

    if (!state.answerRevealed || forceReveal) {
      if (!state.answerRevealed) {
        state.savedBeforeAnswer = {
          board: state.board.map(row => row.slice()),
          errors: state.errors.map(row => row.slice()),
          notes: state.notes.map(row => row.map(s => new Set(s)))
        };
      }
      state.answerRevealed = true;
      endModal.classList.add('hidden');

      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
          const wasCorrect = state.board[r][c] === state.solution[r][c] && !state.errors[r][c];
          state.revealed[r][c] = !wasCorrect;
          state.board[r][c] = state.solution[r][c];
          state.errors[r][c] = false;
          if (!wasCorrect) {
            dropTile(r, c, 0.9 + (r + c) * 0.08);
          }
        }
      }

      sfx.reveal();
      triggerWave(4, 4, 0.24, 14.0);
      markAllDirty();
      updateHUD();
      showToast('Full Sudoku Solution Revealed', 'success');
    } else {
      // Restore player's board if they want to resume solving
      state.answerRevealed = false;
      if (state.savedBeforeAnswer) {
        state.board = state.savedBeforeAnswer.board.map(row => row.slice());
        state.errors = state.savedBeforeAnswer.errors.map(row => row.slice());
        state.notes = state.savedBeforeAnswer.notes.map(row => row.map(s => new Set(s)));
      }
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) state.revealed[r][c] = false;
      }
      markAllDirty();
      updateHUD();
      showToast('Answer Hidden — Back to Your Board', 'info');
    }
  }

  function selectCell(r, c) {
    if (r < 0 || r > 8 || c < 0 || c > 8) return;
    state.selected = { r, c };
    cursorLight.color.setHex(state.errors[r][c] ? 0xe11d48 : 0x3b82f6);
    sfx.select();
    markAllDirty();
  }

  function checkCompletedUnits(r, c) {
    const isRowDone = state.board[r].every((v, idx) => v === state.solution[r][idx]);
    const isColDone = state.board.every((row, idx) => row[c] === state.solution[idx][c]);

    const br = ((r / 3) | 0) * 3;
    const bc = ((c / 3) | 0) * 3;
    let isBoxDone = true;
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if (state.board[br + i][bc + j] !== state.solution[br + i][bc + j]) isBoxDone = false;
      }
    }

    if (isRowDone || isColDone || isBoxDone) {
      sfx.unitClear();
      triggerWave(r, c, state.cfg.waveAmp * 0.85, 15.0);
      spawnSparks(cellObjects[r][c].x, cellObjects[r][c].z, 0x10b981, 18);
      showToast(isBoxDone ? '3×3 Box Completed!' : 'Line Completed!', 'success');
    }
  }

  function checkVictory() {
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (state.board[r][c] !== state.solution[r][c]) return false;
      }
    }
    state.gameOver = true;
    clearInterval(state.timerId);
    sfx.win();
    triggerWave(4, 4, 0.48, 11.0);
    spawnSparks(0, 0, 0x2563eb, 36);
    showEndModal(true);
    return true;
  }

  function clearPeerNotes(r, c, num) {
    for (let i = 0; i < 9; i++) {
      state.notes[r][i].delete(num);
      state.notes[i][c].delete(num);
    }
    const br = ((r / 3) | 0) * 3;
    const bc = ((c / 3) | 0) * 3;
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        state.notes[br + i][bc + j].delete(num);
      }
    }
  }

  function inputNumber(num) {
    if (!state.started || state.gameOver || state.answerRevealed) return;
    const { r, c } = state.selected;
    if (r === -1) {
      showToast('Tap a 3D tile first', 'info');
      return;
    }
    if (state.givens[r][c]) return;

    if (state.notesMode) {
      if (state.board[r][c] !== 0 && !state.errors[r][c]) return;
      state.history.push({ type: 'note', r, c, prevNotes: new Set(state.notes[r][c]) });
      if (state.notes[r][c].has(num)) state.notes[r][c].delete(num);
      else state.notes[r][c].add(num);
      sfx.note();
      cellObjects[r][c].dirty = true;
      return;
    }

    state.history.push({
      type: 'val', r, c,
      prevVal: state.board[r][c],
      prevErr: state.errors[r][c],
      prevNotes: new Set(state.notes[r][c])
    });

    state.board[r][c] = num;
    state.notes[r][c].clear();

    if (num === state.solution[r][c]) {
      state.errors[r][c] = false;
      clearPeerNotes(r, c, num);
      dropTile(r, c, 1.9);
      sfx.place(num);
      spawnSparks(cellObjects[r][c].x, cellObjects[r][c].z, 0x2563eb, 12);
      markAllDirty();
      updateHUD();
      if (!checkVictory()) checkCompletedUnits(r, c);
    } else {
      state.errors[r][c] = true;
      state.mistakes++;
      sfx.error();
      cursorLight.color.setHex(0xe11d48);
      triggerWave(r, c, state.cfg.waveAmp, 16.5);
      applyBoardImpulse(r, c, 0.34);
      spawnSparks(cellObjects[r][c].x, cellObjects[r][c].z, 0xe11d48, 16);
      markAllDirty();
      updateHUD();

      if (state.mistakes >= state.cfg.maxMistakes) {
        state.gameOver = true;
        clearInterval(state.timerId);
        showEndModal(false);
      } else {
        showToast(`Incorrect! ${state.cfg.maxMistakes - state.mistakes} lives left`, 'error');
      }
    }
  }

  function eraseSelected() {
    if (!state.started || state.gameOver || state.answerRevealed) return;
    const { r, c } = state.selected;
    if (r === -1 || state.givens[r][c]) return;
    if (state.board[r][c] === 0 && state.notes[r][c].size === 0) return;

    state.history.push({
      type: 'val', r, c,
      prevVal: state.board[r][c],
      prevErr: state.errors[r][c],
      prevNotes: new Set(state.notes[r][c])
    });
    state.board[r][c] = 0;
    state.errors[r][c] = false;
    state.notes[r][c].clear();
    sfx.erase();
    markAllDirty();
    updateHUD();
  }

  function undoAction() {
    if (!state.started || state.gameOver || state.answerRevealed || state.history.length === 0) return;
    const last = state.history.pop();
    if (last.type === 'note') {
      state.notes[last.r][last.c] = last.prevNotes;
    } else {
      state.board[last.r][last.c] = last.prevVal;
      state.errors[last.r][last.c] = last.prevErr;
      state.notes[last.r][last.c] = last.prevNotes;
    }
    sfx.erase();
    markAllDirty();
    updateHUD();
  }

  function useHint() {
    if (!state.started || state.gameOver || state.answerRevealed) return;
    if (state.hintsLeft <= 0) {
      showToast('No hints remaining — use Answer to view solution', 'error');
      return;
    }

    let { r, c } = state.selected;
    if (r === -1 || state.board[r][c] === state.solution[r][c]) {
      const empty = [];
      for (let i = 0; i < 9; i++) {
        for (let j = 0; j < 9; j++) {
          if (state.board[i][j] !== state.solution[i][j]) empty.push([i, j]);
        }
      }
      if (empty.length === 0) return;
      [r, c] = empty[(Math.random() * empty.length) | 0];
      state.selected = { r, c };
    }

    state.hintsLeft--;
    const correct = state.solution[r][c];
    state.board[r][c] = correct;
    state.errors[r][c] = false;
    state.notes[r][c].clear();
    clearPeerNotes(r, c, correct);
    dropTile(r, c, 2.15);
    sfx.place(correct);
    spawnSparks(cellObjects[r][c].x, cellObjects[r][c].z, 0xf59e0b, 14);
    markAllDirty();
    updateHUD();
    if (!checkVictory()) checkCompletedUnits(r, c);
  }

  function showEndModal(won) {
    document.getElementById('end-icon').textContent = won ? '✦' : '✕';
    document.getElementById('end-icon').style.color = won ? '#059669' : '#e11d48';
    document.getElementById('end-title').textContent = won ? 'PUZZLE SOLVED' : 'OUT OF LIVES';
    document.getElementById('end-subtitle').textContent = won
      ? 'Full equilibrium achieved across all 81 tiles.'
      : 'Start a fresh puzzle or inspect the full solved board.';
    document.getElementById('end-mode').textContent = state.cfg.label;
    document.getElementById('end-time').textContent = formatTime(state.seconds);
    document.getElementById('end-entropy').textContent = `${state.entropy.toFixed(1)} b`;
    document.getElementById('end-torque').textContent = `${state.peakTorque.toFixed(2)} N·m`;
    document.getElementById('btn-end-answer').classList.toggle('hidden', won);
    endModal.classList.remove('hidden');
  }

  /* ============================================================================
     10. UI EVENTS & KEYBOARD SHORTCUTS
     ============================================================================ */
  document.querySelectorAll('.mode-card').forEach(card => {
    card.addEventListener('click', () => startNewGame(card.dataset.mode));
  });

  btnModeOpen.addEventListener('click', () => modeModal.classList.remove('hidden'));
  btnModeClose.addEventListener('click', () => modeModal.classList.add('hidden'));

  // Always generates a completely fresh Sudoku on restart
  document.getElementById('btn-new-game').addEventListener('click', () => startNewGame(state.mode));
  document.getElementById('btn-banner-new').addEventListener('click', () => startNewGame(state.mode));
  document.getElementById('btn-play-again').addEventListener('click', () => startNewGame(state.mode));

  document.getElementById('btn-banner-hide').addEventListener('click', () => toggleSeeAnswer(false));
  document.getElementById('btn-end-answer').addEventListener('click', () => toggleSeeAnswer(true));
  document.getElementById('btn-change-mode').addEventListener('click', () => {
    endModal.classList.add('hidden');
    modeModal.classList.remove('hidden');
  });

  document.querySelectorAll('.num-btn').forEach(btn => {
    btn.addEventListener('click', () => inputNumber(Number(btn.dataset.num)));
  });

  document.getElementById('btn-undo').addEventListener('click', undoAction);
  document.getElementById('btn-erase').addEventListener('click', eraseSelected);
  document.getElementById('btn-hint').addEventListener('click', useHint);
  btnAnswer.addEventListener('click', () => toggleSeeAnswer(false));

  btnNotes.addEventListener('click', () => {
    if (state.answerRevealed) return;
    state.notesMode = !state.notesMode;
    updateHUD();
  });

  const btnCamLock = document.getElementById('btn-cam-lock');
  const iconUnlock = document.getElementById('icon-unlock');
  const iconLock = document.getElementById('icon-lock');

  function toggleCameraLock() {
    state.cameraLocked = !state.cameraLocked;
    btnCamLock.classList.toggle('locked', state.cameraLocked);
    iconUnlock.classList.toggle('hidden', state.cameraLocked);
    iconLock.classList.toggle('hidden', !state.cameraLocked);
    showToast(state.cameraLocked ? 'Camera Orbit Locked' : 'Camera Orbit Unlocked', 'info');
  }

  btnCamLock.addEventListener('click', toggleCameraLock);
  document.getElementById('btn-cam-reset').addEventListener('click', () => resetCamera(false));

  const btnSound = document.getElementById('btn-sound');
  const iconSoundOn = document.getElementById('icon-sound-on');
  const iconSoundOff = document.getElementById('icon-sound-off');
  btnSound.addEventListener('click', () => {
    sfx.enabled = !sfx.enabled;
    btnSound.classList.toggle('active', sfx.enabled);
    iconSoundOn.classList.toggle('hidden', !sfx.enabled);
    iconSoundOff.classList.toggle('hidden', sfx.enabled);
  });

  window.addEventListener('keydown', (e) => {
    if (!modeModal.classList.contains('hidden') || !endModal.classList.contains('hidden')) return;
    if (e.key >= '1' && e.key <= '9') inputNumber(Number(e.key));
    else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') eraseSelected();
    else if (e.key === 'n' || e.key === 'N') { if (!state.answerRevealed) { state.notesMode = !state.notesMode; updateHUD(); } }
    else if (e.key === 'z' || e.key === 'Z') undoAction();
    else if (e.key === 'h' || e.key === 'H') useHint();
    else if (e.key === 'a' || e.key === 'A') toggleSeeAnswer(false);
    else if (e.key === 'r' || e.key === 'R') resetCamera(false);
    else if (e.key === 'l' || e.key === 'L') toggleCameraLock();
    else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      let { r, c } = state.selected;
      if (r === -1) { r = 4; c = 4; }
      else {
        if (e.key === 'ArrowUp') r = (r + 8) % 9;
        if (e.key === 'ArrowDown') r = (r + 1) % 9;
        if (e.key === 'ArrowLeft') c = (c + 8) % 9;
        if (e.key === 'ArrowRight') c = (c + 1) % 9;
      }
      selectCell(r, c);
    }
  });

  /* ============================================================================
     11. MAIN RENDER & PHYSICS LOOP
     ============================================================================ */
  resetCamera(true);

  let lastTime = performance.now();
  let hudTick = 0;

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    stepPhysics(dt);
    updateCamera(dt);

    hudTick += dt;
    if (hudTick >= 0.1) {
      hudTick = 0;
      hudTorque.textContent = `${physics.torqueMag.toFixed(2)} N·m`;
    }

    renderer.render(scene, camera);
  }

  requestAnimationFrame(animate);
})();