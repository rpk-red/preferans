import { Component, For, Match, Show, Switch, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import Hand3D from "./components/Hand3D";

const suitSymbols: Record<string, string> = {
  C: "♣",
  D: "♦",
  H: "♥",
  S: "♠"
};

const rankOrder = ["7", "8", "9", "10", "J", "Q", "K", "A"] as const;
const rankIndex = Object.fromEntries(rankOrder.map((rank, idx) => [rank, idx]));
const suitOrder: Record<string, number> = { S: 0, H: 1, D: 2, C: 3 };
const bidLabels: Record<string, string> = {
  clubs: "Tref",
  diamonds: "Karo",
  hearts: "Herc",
  spades: "Pik",
  no_trump: "Bez aduta",
  pass: "Pas"
};

type GameMode = "multiplayer" | "solo";

type Card = {
  suit: keyof typeof suitSymbols;
  rank: (typeof rankOrder)[number];
  value: number;
  label: string;
  code: string;
};

type TrickEntry = { playerIndex: number; card: Card };

type PlayerInfo = {
  name: string;
  seat: number;
  isConnected: boolean;
  isDeclarer: boolean;
  isBot: boolean;
};

type BidState = {
  currentPlayerIndex: number;
  highestBid: ({ id: string; label: string; trump: string; strength: number } & { playerIndex: number }) | null;
  passesInRow: number;
  bids: { playerIndex: number; bid: string }[];
};

type GameSnapshot = {
  id: string;
  state: "waiting" | "bidding" | "talon" | "discarding" | "playing" | "finished";
  mode: GameMode;
  players: PlayerInfo[];
  me: number;
  bidding: BidState | null;
  highestBid: BidState["highestBid"];
  currentPlayerIndex: number;
  declarerIndex: number | null;
  trump: string | null;
  trick: TrickEntry[];
  trickLeaderIndex: number | null;
  tricksWon: number[];
  messageLog: string[];
  talonCount: number;
  hand: Card[];
  canTakeTalon: boolean;
  canDiscard: boolean;
  availableBids: { id: string; label: string }[];
};

type JoinPayload = { gameId: string; playerName: string; mode: GameMode };

type ClientMessage =
  | { type: "joinTable"; payload: JoinPayload }
  | { type: "bid"; payload: { gameId: string; bidId: string } }
  | { type: "takeTalon"; payload: { gameId: string } }
  | { type: "discard"; payload: { gameId: string; cardCodes: string[] } }
  | { type: "playCard"; payload: { gameId: string; cardCode: string } }
  | { type: "requestNewDeal"; payload: { gameId: string } };

type ServerMessage =
  | { type: "state"; payload: GameSnapshot }
  | { type: "status"; payload: string }
  | { type: "error"; payload: string };

const App: Component = () => {
  const [connectionStatus, setConnectionStatus] = createSignal("Povezivanje...");
  const [gameState, setGameState] = createSignal<GameSnapshot | null>(null);
  const [showJoin, setShowJoin] = createSignal(true);
  const [selectedDiscards, setSelectedDiscards] = createSignal<string[]>([]);
  const [lastJoin, setLastJoin] = createSignal<JoinPayload | null>(null);

  let socket: WebSocket | null = null;
  let reconnectTimer: number | undefined;

  const sortedHand = createMemo(() => {
    const state = gameState();
    if (!state) {
      return [] as Card[];
    }
    return [...state.hand].sort((a, b) => {
      if (a.suit === b.suit) {
        return (rankIndex[b.rank] ?? 0) - (rankIndex[a.rank] ?? 0);
      }
      return (suitOrder[a.suit] ?? 0) - (suitOrder[b.suit] ?? 0);
    });
  });

  const legalCards = createMemo(() => {
    const state = gameState();
    if (!state || state.state !== "playing" || state.me !== state.currentPlayerIndex) {
      return new Set(state?.hand.map((card) => card.code) ?? []);
    }
    if (state.trick.length === 0) {
      return new Set(state.hand.map((card) => card.code));
    }
    const leadSuit = state.trick[0].card.suit;
    const hasLead = state.hand.some((card) => card.suit === leadSuit);
    if (hasLead) {
      return new Set(state.hand.filter((card) => card.suit === leadSuit).map((card) => card.code));
    }
    if (state.trump && state.trump !== "NT") {
      const hasTrump = state.hand.some((card) => card.suit === state.trump);
      if (hasTrump) {
        return new Set(state.hand.filter((card) => card.suit === state.trump).map((card) => card.code));
      }
    }
    return new Set(state.hand.map((card) => card.code));
  });

  const handSelection = createMemo(() => {
    const state = gameState();
    if (state?.canDiscard) {
      return new Set(selectedDiscards());
    }
    return new Set<string>();
  });

  const handMode = createMemo<"view" | "discard" | "play">(() => {
    const state = gameState();
    if (!state) {
      return "view";
    }
    if (state.canDiscard) {
      return "discard";
    }
    if (state.state === "playing") {
      return "play";
    }
    return "view";
  });

  const handInteractionEnabled = createMemo(() => {
    const state = gameState();
    if (!state) {
      return false;
    }
    if (state.canDiscard) {
      return true;
    }
    if (state.state === "playing") {
      return state.currentPlayerIndex === state.me;
    }
    return false;
  });

  const gameStatus = createMemo(() => {
    const state = gameState();
    if (!state) {
      return "Pridružite se stolu da biste započeli.";
    }
    switch (state.state) {
      case "waiting":
        return `Čeka se da se sto popuni (${state.players.length}/3).`;
      case "bidding": {
        const bidder = getPlayerName(state, state.bidding?.currentPlayerIndex);
        const highest = state.highestBid ? `Najviša licitacija: ${state.highestBid.label}. ` : "";
        return `${highest}${bidder ? `Na potezu je ${bidder}.` : ""}`;
      }
      case "talon": {
        const declarer = getPlayerName(state, state.declarerIndex);
        return `${declarer} treba da uzme talon.`;
      }
      case "discarding":
        return "Deklarer bira dve karte za odbacivanje.";
      case "playing": {
        const active = getPlayerName(state, state.currentPlayerIndex);
        return active ? `Na potezu je ${active}.` : "Igra u toku.";
      }
      case "finished":
        return "Partija je završena. Zapocnite novu podelu kada budete spremni.";
      default:
        return "";
    }
  });

  function getPlayerName(state: GameSnapshot, index?: number | null) {
    if (index == null || index < 0) {
      return "";
    }
    return state.players[index]?.name ?? "";
  }

  function formatTrump(trump: string | null) {
    if (!trump) {
      return "Nije određen";
    }
    if (trump === "NT") {
      return "Bez aduta";
    }
    const label =
      trump === "S" ? "Pik" : trump === "H" ? "Herc" : trump === "D" ? "Karo" : trump === "C" ? "Tref" : trump;
    return `${label} ${suitSymbols[trump] ?? ""}`.trim();
  }

  function cleanupSocket() {
    if (socket) {
      socket.onopen = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close();
      }
      socket = null;
    }
  }

  function scheduleReconnect() {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = window.setTimeout(() => {
      setupSocket();
    }, 1200);
  }

  function setupSocket() {
    cleanupSocket();
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const wsUrl = `${protocol}://${window.location.host}/ws`;
    setConnectionStatus("Povezivanje sa serverom...");
    socket = new WebSocket(wsUrl);
    socket.onopen = () => {
      setConnectionStatus("Povezano sa serverom.");
      const payload = lastJoin();
      if (payload) {
        sendMessage({ type: "joinTable", payload });
      }
    };
    socket.onclose = () => {
      setConnectionStatus("Veza je prekinuta. Pokušavam ponovo...");
      scheduleReconnect();
    };
    socket.onerror = () => {
      setConnectionStatus("Greška pri povezivanju.");
      socket?.close();
    };
    socket.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data) as ServerMessage;
        switch (message.type) {
          case "state":
            setGameState(message.payload);
            setShowJoin(false);
            if (!message.payload.canDiscard) {
              setSelectedDiscards([]);
            } else {
              setSelectedDiscards((current) =>
                current.filter((code) => message.payload.hand.some((card) => card.code === code))
              );
            }
            break;
          case "status":
            setConnectionStatus(message.payload);
            break;
          case "error":
            setConnectionStatus(message.payload);
            setShowJoin(true);
            break;
          default:
            break;
        }
      } catch (error) {
        console.error("Neuspešno parsiranje poruke", error);
      }
    };
  }

  function sendMessage(message: ClientMessage) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setConnectionStatus("Veza sa serverom nije aktivna.");
      return;
    }
    socket.send(JSON.stringify(message));
  }

  function handleJoinSubmit(event: Event) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const gameId = String(formData.get("gameId") || "").trim().toLowerCase();
    if (!gameId) {
      return;
    }
    const payload: JoinPayload = {
      gameId,
      playerName: String(formData.get("playerName") || "Igrač").trim() || "Igrač",
      mode: (formData.get("mode") as GameMode) || "multiplayer"
    };
    setLastJoin(payload);
    setShowJoin(false);
    setConnectionStatus("Čekanje potvrde servera...");
    sendMessage({ type: "joinTable", payload });
  }

  function toggleDiscard(code: string) {
    const state = gameState();
    if (!state?.canDiscard) {
      return;
    }
    setSelectedDiscards((current) => {
      const exists = current.includes(code);
      if (exists) {
        return current.filter((item) => item !== code);
      }
      if (current.length >= 2) {
        return current;
      }
      return [...current, code];
    });
  }

  function requestDiscard() {
    const state = gameState();
    if (!state?.canDiscard) {
      return;
    }
    const cards = selectedDiscards();
    if (cards.length !== 2) {
      return;
    }
    sendMessage({ type: "discard", payload: { gameId: state.id, cardCodes: cards } });
  }

  function requestBid(bidId: string) {
    const state = gameState();
    if (!state) {
      return;
    }
    sendMessage({ type: "bid", payload: { gameId: state.id, bidId } });
  }

  function requestTalon() {
    const state = gameState();
    if (!state?.canTakeTalon) {
      return;
    }
    sendMessage({ type: "takeTalon", payload: { gameId: state.id } });
  }

  function playCard(code: string) {
    const state = gameState();
    if (!state || state.state !== "playing" || state.currentPlayerIndex !== state.me) {
      return;
    }
    if (!legalCards().has(code)) {
      return;
    }
    sendMessage({ type: "playCard", payload: { gameId: state.id, cardCode: code } });
  }

  function requestNewDeal() {
    const state = gameState();
    if (!state || state.state !== "finished") {
      return;
    }
    sendMessage({ type: "requestNewDeal", payload: { gameId: state.id } });
  }

  onMount(() => {
    setupSocket();
  });

  onCleanup(() => {
    window.clearTimeout(reconnectTimer);
    cleanupSocket();
  });

  return (
    <div class="app">
      <header class="app__header">
        <h1>Preferans</h1>
        <p>{connectionStatus()}</p>
      </header>

      <section class="status-panel">
        <p>{gameStatus()}</p>
        <Show when={gameState()?.trump}>
          <p>Adut: {formatTrump(gameState()?.trump ?? null)}</p>
        </Show>
      </section>

      <Show when={showJoin()}>
        <div class="overlay">
          <form class="join-form" onSubmit={handleJoinSubmit}>
            <h2>Pridruži se stolu</h2>
            <label>
              ID stola
              <input name="gameId" type="text" placeholder="npr. glavna" required />
            </label>
            <label>
              Ime igrača
              <input name="playerName" type="text" placeholder="Vaše ime" maxlength={20} />
            </label>
            <fieldset>
              <legend>Režim igre</legend>
              <label class="radio">
                <input type="radio" name="mode" value="multiplayer" checked /> Više igrača
              </label>
              <label class="radio">
                <input type="radio" name="mode" value="solo" /> Solo (računari popunjavaju sto)
              </label>
            </fieldset>
            <button type="submit">Pridruži se</button>
          </form>
        </div>
      </Show>

      <Show when={gameState()} fallback={<p class="info">Prijavite se u partiju kako biste videli tok igre.</p>}>
        {(state) => (
          <>
            <div class="panels">
              <section class="panel players">
                <h3>Igrači</h3>
                <ul>
                  <For each={[0, 1, 2]}>
                    {(idx) => {
                      const player = state.players?.[idx];
                      return (
                        <li classList={{ active: state.currentPlayerIndex === idx && state.state !== "waiting", bot: player?.isBot }}>
                          <div class="player-name">{player ? player.name : `Slobodno mesto ${idx + 1}`}</div>
                          <div class="player-status">
                            <Switch fallback="čeka se igrač">
                              <Match when={!player}>čeka se igrač</Match>
                              <Match when={player?.isBot}>računar</Match>
                              <Match when={!player?.isConnected}>offline</Match>
                              <Match when={state.state === "waiting"}>spreman</Match>
                              <Match when={state.currentPlayerIndex === idx && state.state !== "finished"}>na potezu</Match>
                              <Match when={true}>u igri</Match>
                            </Switch>
                          </div>
                        </li>
                      );
                    }}
                  </For>
                </ul>
              </section>

              <section class="panel bidding">
                <h3>Licitacija</h3>
                <Show when={state.state === "bidding"}>
                  <p>
                    Na potezu: {getPlayerName(state, state.bidding?.currentPlayerIndex)}
                    {state.highestBid ? ` • Najviše: ${state.highestBid.label}` : ""}
                  </p>
                  <div class="actions">
                    <For each={state.availableBids}>
                      {(bid) => (
                        <button type="button" onClick={() => requestBid(bid.id)} disabled={state.me !== state.bidding?.currentPlayerIndex}>
                          {bid.label}
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={state.bidding?.bids?.length}>
                  <ul class="history">
                    <For each={state.bidding?.bids || []}>
                      {(entry) => (
                        <li>
                          {getPlayerName(state, entry.playerIndex)}: {bidLabels[entry.bid] ?? entry.bid}
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </section>

              <section class="panel talon">
                <h3>Talon</h3>
                <p>Broj karata: {state.talonCount}</p>
                <Show when={state.canTakeTalon}>
                  <button type="button" onClick={requestTalon}>Uzmi talon</button>
                </Show>
                <Show when={state.canDiscard}>
                  <button type="button" class="primary" disabled={selectedDiscards().length !== 2} onClick={requestDiscard}>
                    Odbaci dve karte
                  </button>
                  <p>Izabrano: {selectedDiscards().length}/2</p>
                </Show>
              </section>

              <section class="panel trick">
                <h3>Tekući štih</h3>
                <div class="trick-cards">
                  <For each={state.trick ?? []}>
                    {(entry) => (
                      <div class="card">
                        <span class="card-face">{entry.card.rank + suitSymbols[entry.card.suit]}</span>
                        <span class="card-owner">{getPlayerName(state, entry.playerIndex)}</span>
                      </div>
                    )}
                  </For>
                </div>
              </section>

              <section class="panel scoreboard">
                <h3>Osvojeni štihovi</h3>
                <ul>
                  <For each={state.players ?? []}>
                    {(player, idx) => (
                      <li>
                        {player?.name ?? `Igrač ${idx() + 1}`}: {state.tricksWon?.[idx()] ?? 0}
                      </li>
                    )}
                  </For>
                </ul>
                <Show when={state.state === "finished"}>
                  <button type="button" onClick={requestNewDeal}>Nova podela</button>
                </Show>
              </section>

              <section class="panel messages">
                <h3>Događaji</h3>
                <ul>
                  <For each={state.messageLog ?? []}>
                    {(msg) => (
                      <li>{msg}</li>
                    )}
                  </For>
                </ul>
              </section>
            </div>

            <section class="hand-panel">
              <h3>Moja ruka</h3>
              <Hand3D
                cards={sortedHand()}
                selected={handSelection()}
                legal={legalCards()}
                interactionEnabled={handInteractionEnabled()}
                mode={handMode()}
                onCardChosen={(code) => {
                  if (state.canDiscard) {
                    toggleDiscard(code);
                  } else if (state.state === "playing") {
                    playCard(code);
                  }
                }}
              />
            </section>
          </>
        )}
      </Show>
    </div>
  );
};

export default App;
