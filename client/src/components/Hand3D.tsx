import { Component, createEffect, onCleanup, onMount } from "solid-js";
import * as THREE from "three";

type HandCard = {
  code: string;
  rank: string;
  suit: string;
  label: string;
};

type Hand3DProps = {
  cards: HandCard[];
  selected: Set<string>;
  legal: Set<string>;
  interactionEnabled: boolean;
  mode: "view" | "discard" | "play";
  onCardChosen: (code: string) => void;
};

const CARD_WIDTH = 1.95;
const CARD_HEIGHT = 2.75;
const FAN_SPREAD_MAX = 0.55;
const BASE_TILT_X = -0.35;

const Hand3D: Component<Hand3DProps> = (props) => {
  let container: HTMLDivElement | undefined;
  let renderer: THREE.WebGLRenderer | undefined;
  let scene: THREE.Scene | undefined;
  let camera: THREE.PerspectiveCamera | undefined;
  let animationHandle = 0;

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const cardMeshes = new Map<string, THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>();

  const cardGeometry = new THREE.PlaneGeometry(CARD_WIDTH, CARD_HEIGHT, 1, 1);
  const cardGroup = new THREE.Group();
  cardGroup.rotation.x = BASE_TILT_X;

  let hoveredCode: string | null = null;

  function ensureRenderer() {
    if (!container) return;
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    container.appendChild(renderer.domElement);
  }

  function ensureScene() {
    if (scene && camera) return;
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, -1.5, 0);
    scene.add(cardGroup);

    const ambient = new THREE.AmbientLight(0xffffff, 1.1);
    scene.add(ambient);

    const dir = new THREE.DirectionalLight(0xffffff, 0.4);
    dir.position.set(-3, 6, 8);
    scene.add(dir);
  }

  function layoutCards(cards: HandCard[]) {
    const total = cards.length;
    if (!scene || !camera) return;

    const spread = Math.min(FAN_SPREAD_MAX, total * 0.08);

    cards.forEach((card, index) => {
      const mesh = cardMeshes.get(card.code);
      if (!mesh) return;
      const centerOffset = (total - 1) / 2;
      const ratio = total <= 1 ? 0.5 : index / (total - 1);
      const angle = (ratio - 0.5) * spread * Math.PI;
      const baseX = (index - centerOffset) * 1.35;
      const baseY = -Math.abs(angle) * 1.05 - 1.6;

      mesh.userData.baseX = baseX;
      mesh.userData.baseY = baseY;
      mesh.userData.baseAngle = angle;

      mesh.position.x = baseX;
      mesh.position.y = baseY;
      mesh.position.z = index * 0.02;
      mesh.rotation.set(BASE_TILT_X + 0.12, 0, angle);
    });
  }

  function isRedSuit(card: HandCard) {
    return card.suit === "H" || card.suit === "D";
  }

  function createCardTexture(card: HandCard, state: { selected: boolean; hovered: boolean; disabled: boolean }) {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 768;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return new THREE.CanvasTexture(canvas);
    }

    ctx.fillStyle = "rgba(12, 18, 32, 0.6)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const cardRadius = 42;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cardRadius, 0);
    ctx.lineTo(canvas.width - cardRadius, 0);
    ctx.quadraticCurveTo(canvas.width, 0, canvas.width, cardRadius);
    ctx.lineTo(canvas.width, canvas.height - cardRadius);
    ctx.quadraticCurveTo(canvas.width, canvas.height, canvas.width - cardRadius, canvas.height);
    ctx.lineTo(cardRadius, canvas.height);
    ctx.quadraticCurveTo(0, canvas.height, 0, canvas.height - cardRadius);
    ctx.lineTo(0, cardRadius);
    ctx.quadraticCurveTo(0, 0, cardRadius, 0);
    ctx.closePath();
    ctx.clip();

    const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    if (state.disabled) {
      gradient.addColorStop(0, "#2c3248");
      gradient.addColorStop(1, "#20253b");
    } else if (state.selected) {
      gradient.addColorStop(0, "#1f375f");
      gradient.addColorStop(1, "#315a9f");
    } else if (state.hovered) {
      gradient.addColorStop(0, "#2b3f6e");
      gradient.addColorStop(1, "#1b2b4c");
    } else {
      gradient.addColorStop(0, "#fdfdfd");
      gradient.addColorStop(1, "#e0e5ff");
    }
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.restore();

    ctx.lineWidth = 18;
    ctx.strokeStyle = state.selected ? "#67d4ff" : state.hovered ? "#7fa5ff" : "#14192b";
    ctx.stroke();

    ctx.fillStyle = isRedSuit(card) ? "#d85064" : "#182239";
    ctx.font = "bold 160px 'Segoe UI', system-ui";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(card.rank, 60, 60);

    ctx.font = "bold 140px 'Segoe UI', system-ui";
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    const suitSymbol = card.suit === "H" ? "♥" : card.suit === "D" ? "♦" : card.suit === "S" ? "♠" : "♣";
    ctx.fillText(suitSymbol, canvas.width - 70, 80);

    ctx.font = "600 100px 'Segoe UI', system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(card.label, canvas.width / 2, canvas.height - 70);

    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = renderer?.capabilities.getMaxAnisotropy?.() ?? 0;
    texture.needsUpdate = true;
    return texture;
  }

  function updateCardAppearance(mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>, card: HandCard) {
    const selected = props.selected.has(card.code);
    const hovered = hoveredCode === card.code && props.interactionEnabled;
    const disabled = props.mode === "play"
      ? !props.interactionEnabled || !props.legal.has(card.code)
      : props.mode === "discard"
      ? !props.interactionEnabled
      : true;
    const stateKey = `${selected ? "1" : "0"}${hovered ? "1" : "0"}${disabled ? "1" : "0"}`;
    if (mesh.userData.stateKey === stateKey) {
      const baseY = mesh.userData.baseY ?? mesh.position.y;
      const lift = selected ? 0.9 : hovered ? 0.5 : 0;
      mesh.position.y = baseY + lift;
      mesh.rotation.x = BASE_TILT_X + 0.12 + (selected ? 0.08 : 0) + (hovered ? 0.04 : 0);
      return;
    }

    const prevMap = mesh.material.map;
    const texture = createCardTexture(card, { selected, hovered, disabled });
    mesh.material.map = texture;
    mesh.material.transparent = true;
    mesh.material.needsUpdate = true;
    prevMap?.dispose();

    const baseY = mesh.userData.baseY ?? mesh.position.y;
    const lift = selected ? 0.9 : hovered ? 0.5 : 0;
    mesh.position.y = baseY + lift;
    mesh.rotation.x = BASE_TILT_X + 0.12 + (selected ? 0.08 : 0) + (hovered ? 0.04 : 0);
    mesh.userData.stateKey = stateKey;
  }

  function syncCards(cards: HandCard[]) {
    const existing = new Set(cardMeshes.keys());

    cards.forEach((card) => {
      existing.delete(card.code);
      let mesh = cardMeshes.get(card.code);
      if (!mesh) {
        const material = new THREE.MeshBasicMaterial({ transparent: true });
        mesh = new THREE.Mesh(cardGeometry, material);
        mesh.userData.card = card;
        cardGroup.add(mesh);
        cardMeshes.set(card.code, mesh);
      }
      mesh.userData.card = card;
    });

    existing.forEach((code) => {
      const mesh = cardMeshes.get(code);
      if (!mesh) return;
      const material = mesh.material;
      const map = material.map;
      cardGroup.remove(mesh);
      map?.dispose();
      material.dispose();
      cardMeshes.delete(code);
    });

    layoutCards(cards);

    cards.forEach((card) => {
      const mesh = cardMeshes.get(card.code);
      if (mesh) {
        updateCardAppearance(mesh, card);
      }
    });
  }

  function performRaycast(event: PointerEvent) {
    if (!renderer || !camera) return;
    if (!props.interactionEnabled) {
      if (hoveredCode) {
        hoveredCode = null;
        props.cards.forEach((card) => {
          const mesh = cardMeshes.get(card.code);
          if (mesh) {
            updateCardAppearance(mesh, card);
          }
        });
      }
      return;
    }
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const intersects = raycaster.intersectObjects(cardGroup.children, false);
    const first = intersects.find((item) => item.object.visible) ?? null;
    const code = first?.object?.userData?.card?.code as string | undefined;
    const nextCode = code ?? null;
    if (hoveredCode === nextCode) return;
    hoveredCode = nextCode;
    props.cards.forEach((card) => {
      const mesh = cardMeshes.get(card.code);
      if (mesh) {
        updateCardAppearance(mesh, card);
      }
    });
  }

  function handlePointerLeave() {
    if (!hoveredCode) return;
    hoveredCode = null;
    props.cards.forEach((card) => {
      const mesh = cardMeshes.get(card.code);
      if (mesh) {
        updateCardAppearance(mesh, card);
      }
    });
  }

  function handleClick() {
    if (!hoveredCode || !props.interactionEnabled) {
      return;
    }
    if (props.mode === "play" && !props.legal.has(hoveredCode)) {
      return;
    }
    props.onCardChosen(hoveredCode);
  }

  function renderLoop() {
    if (renderer && scene && camera) {
      renderer.render(scene, camera);
    }
    animationHandle = requestAnimationFrame(renderLoop);
  }

  function resizeRenderer() {
    if (!renderer || !camera || !container) return;
    const width = container.clientWidth;
    const height = container.clientHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  onMount(() => {
    ensureRenderer();
    ensureScene();
    resizeRenderer();
    renderer?.domElement.addEventListener("pointermove", performRaycast);
    renderer?.domElement.addEventListener("pointerleave", handlePointerLeave);
    renderer?.domElement.addEventListener("click", handleClick);
    window.addEventListener("resize", resizeRenderer);
    renderLoop();
  });

  onCleanup(() => {
    cancelAnimationFrame(animationHandle);
    window.removeEventListener("resize", resizeRenderer);
    renderer?.domElement.removeEventListener("pointermove", performRaycast);
    renderer?.domElement.removeEventListener("pointerleave", handlePointerLeave);
    renderer?.domElement.removeEventListener("click", handleClick);
    cardMeshes.forEach((mesh) => {
      const material = mesh.material;
      const map = material.map;
      map?.dispose();
      material.dispose();
    });
    cardGeometry.dispose();
    renderer?.dispose();
    scene?.clear();
  });

  createEffect(() => {
    if (!props.cards) return;
    ensureRenderer();
    ensureScene();
    syncCards(props.cards);
    resizeRenderer();
  });

  createEffect(() => {
    props.cards.forEach((card) => {
      const mesh = cardMeshes.get(card.code);
      if (mesh) {
        updateCardAppearance(mesh, card);
      }
    });
  });

  createEffect(() => {
    if (renderer?.domElement) {
      renderer.domElement.style.cursor = props.interactionEnabled ? "pointer" : "default";
    }
  });

  return <div class="hand-3d" ref={container} />;
};

export default Hand3D;
