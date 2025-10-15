import { randomUUID } from "crypto";
import { join } from "path";

const RANKS = ["7", "8", "9", "10", "J", "Q", "K", "A"] as const;
const SUITS = [
  { id: "C", label: "Tref", symbol: "♣" },
  { id: "D", label: "Karo", symbol: "♦" },
  { id: "H", label: "Herc", symbol: "♥" },
  { id: "S", label: "Pik", symbol: "♠" }
] as const;

const BID_SEQUENCE = [
  { id: "clubs", label: "Tref", trump: "C", strength: 1 },
  { id: "diamonds", label: "Karo", trump: "D", strength: 2 },
  { id: "hearts", label: "Herc", trump: "H", strength: 3 },
  { id: "spades", label: "Pik", trump: "S", strength: 4 },
  { id: "no_trump", label: "Bez aduta", trump: "NT", strength: 5 }
] as const;

type BidId = (typeof BID_SEQUENCE)[number]["id"] | "pass";

type SuitId = (typeof SUITS)[number]["id"];

type Card = {
  suit: SuitId;
  rank: (typeof RANKS)[number];
  value: number;
  label: string;
  code: string;
};

type Player = {
  id: string;
  socketId: string | null;
  name: string;
  isBot?: boolean;
};

type BidState = {
  currentPlayerIndex: number;
  highestBid: (typeof BID_SEQUENCE)[number] & { playerIndex: number } | null;
  passesInRow: number;
  bids: { playerIndex: number; bid: BidId }[];
};

type TrickEntry = { playerIndex: number; card: Card };

type GameMode = "multiplayer" | "solo";

type GameState =
  | "waiting"
  | "bidding"
  | "talon"
  | "discarding"
  | "playing"
  | "finished";

type Game = {
  id: string;
  players: Player[];
  state: GameState;
  mode: GameMode;
  botTimeout: ReturnType<typeof setTimeout> | null;
  botCounter: number;
  deck: Card[];
  hands: Record<string, Card[]>;
  talon: Card[];
  bidding: BidState | null;
  declarerIndex: number | null;
  trump: SuitId | "NT" | null;
  trick: TrickEntry[];
  trickLeaderIndex: number | null;
  tricksWon: number[];
  currentPlayerIndex: number;
  messageLog: string[];
};

type ClientMessage =
  | { type: "joinTable"; payload: { gameId: string; playerName: string; mode: GameMode } }
  | { type: "bid"; payload: { gameId: string; bidId: BidId } }
  | { type: "takeTalon"; payload: { gameId: string } }
  | { type: "discard"; payload: { gameId: string; cardCodes: string[] } }
  | { type: "playCard"; payload: { gameId: string; cardCode: string } }
  | { type: "requestNewDeal"; payload: { gameId: string } };

type SanitizedPlayer = {
  name: string;
  seat: number;
  isConnected: boolean;
  isDeclarer: boolean;
  isBot: boolean;
};

type SanitizedState = {
  id: string;
  state: GameState;
  mode: GameMode;
  players: SanitizedPlayer[];
  me: number;
  bidding: BidState | null;
  highestBid: BidState["highestBid"];
  currentPlayerIndex: number;
  declarerIndex: number | null;
  trump: Game["trump"];
  trick: TrickEntry[];
  trickLeaderIndex: number | null;
  tricksWon: number[];
  messageLog: string[];
  talonCount: number;
  hand: Card[];
  canTakeTalon: boolean;
  canDiscard: boolean;
  availableBids: { id: BidId; label: string }[];
};

type ServerMessage =
  | { type: "state"; payload: SanitizedState }
  | { type: "status"; payload: string }
  | { type: "error"; payload: string };

type WSData = {
  connectionId: string;
  gameId?: string;
  playerId?: string;
};

const BOT_THINK_DELAY = 650;
const RANK_WEIGHTS: Record<Card["rank"], number> = {
  "7": 0,
  "8": 1,
  "9": 2,
  "10": 3,
  J: 4,
  Q: 5,
  K: 6,
  A: 7
};

const games = new Map<string, Game>();
const sockets = new Map<string, ServerWebSocket<WSData>>();

const clientDistRoot = join(import.meta.dir, "../client/dist");

function createDeck(): Card[] {
  const deck: Card[] = [];
  SUITS.forEach((suit) => {
    RANKS.forEach((rank, index) => {
      deck.push({
        suit: suit.id,
        rank,
        value: index,
        label: `${rank}${suit.symbol}`,
        code: `${suit.id}-${rank}`
      });
    });
  });
  return deck;
}

function shuffle<T>(array: T[]): T[] {
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function getGame(gameId: string): Game {
  let game = games.get(gameId);
  if (!game) {
    game = {
      id: gameId,
      players: [],
      state: "waiting",
      mode: "multiplayer",
      botTimeout: null,
      botCounter: 0,
      deck: [],
      hands: {},
      talon: [],
      bidding: null,
      declarerIndex: null,
      trump: null,
      trick: [],
      trickLeaderIndex: null,
      tricksWon: [0, 0, 0],
      currentPlayerIndex: 0,
      messageLog: []
    };
    games.set(gameId, game);
  }
  return game;
}

function availableBids(game: Game, playerIndex: number) {
  if (game.state !== "bidding" || !game.bidding || game.bidding.currentPlayerIndex !== playerIndex) {
    return [] as { id: BidId; label: string }[];
  }
  const options: { id: BidId; label: string }[] = [{ id: "pass", label: "Pas" }];
  const currentStrength = game.bidding.highestBid ? game.bidding.highestBid.strength : 0;
  BID_SEQUENCE.forEach((bid) => {
    if (bid.strength > currentStrength) {
      options.push({ id: bid.id, label: bid.label });
    }
  });
  return options;
}

function ensureSoloBots(game: Game) {
  if (game.mode !== "solo") {
    return;
  }
  while (game.players.length < 3) {
    game.botCounter += 1;
    const bot: Player = {
      id: `bot-${game.id}-${game.botCounter}`,
      socketId: null,
      name: `Računar ${game.botCounter}`,
      isBot: true
    };
    game.players.push(bot);
    game.messageLog.push(`${bot.name} se priključuje kao računar.`);
  }
}

function getHandForPlayer(game: Game, playerIndex: number) {
  const player = game.players[playerIndex];
  if (!player) {
    return [] as Card[];
  }
  return [...(game.hands[player.id] || [])];
}

function evaluateSuitStrength(hand: Card[], suitId: SuitId) {
  const cards = hand.filter((card) => card.suit === suitId);
  if (cards.length === 0) {
    return 0;
  }
  const base = cards.reduce((sum, card) => sum + (RANK_WEIGHTS[card.rank] || 0), 0);
  let bonus = 0;
  if (cards.length >= 5) {
    bonus = 5;
  } else if (cards.length === 4) {
    bonus = 3;
  } else if (cards.length === 3) {
    bonus = 1;
  }
  return base + bonus;
}

function evaluateNoTrumpStrength(hand: Card[]) {
  const total = hand.reduce((sum, card) => sum + (RANK_WEIGHTS[card.rank] || 0), 0);
  const uniqueSuits = new Set(hand.map((card) => card.suit)).size;
  const distributionBonus = uniqueSuits === 4 ? 4 : uniqueSuits === 3 ? 2 : 0;
  return total + distributionBonus;
}

function botChooseBid(game: Game, playerIndex: number): BidId | null {
  const options = availableBids(game, playerIndex);
  if (options.length === 0) {
    return null;
  }
  const hand = getHandForPlayer(game, playerIndex);
  if (hand.length === 0) {
    return "pass";
  }
  const nonPassOptions = options.filter((option) => option.id !== "pass");
  if (nonPassOptions.length === 0) {
    return "pass";
  }

  const suitStrengths = SUITS.reduce<Record<string, number>>((acc, suit) => {
    acc[suit.id] = evaluateSuitStrength(hand, suit.id);
    return acc;
  }, {});
  const ntStrength = evaluateNoTrumpStrength(hand);

  let bestChoice: { id: BidId; score: number; details: (typeof BID_SEQUENCE)[number] } | null = null;
  nonPassOptions.forEach((option) => {
    const details = BID_SEQUENCE.find((bid) => bid.id === option.id);
    if (!details) {
      return;
    }
    const baseScore = details.trump === "NT" ? ntStrength : suitStrengths[details.trump] || 0;
    const score = baseScore + details.strength * 0.6;
    if (!bestChoice || score > bestChoice.score) {
      bestChoice = { id: option.id, score, details };
    }
  });

  if (!bestChoice) {
    return "pass";
  }

  const threshold = bestChoice.details.trump === "NT" ? 21 : 13;
  if (bestChoice.score < threshold) {
    return "pass";
  }
  return bestChoice.id;
}

function botChooseDiscards(game: Game, playerIndex: number) {
  const hand = getHandForPlayer(game, playerIndex);
  if (hand.length <= 2) {
    return hand.map((card) => card.code);
  }
  hand.sort((a, b) => (RANK_WEIGHTS[a.rank] || 0) - (RANK_WEIGHTS[b.rank] || 0));
  return hand.slice(0, 2).map((card) => card.code);
}

function legalCardsForPlay(game: Game, playerIndex: number) {
  const hand = getHandForPlayer(game, playerIndex);
  if (hand.length === 0) {
    return [] as Card[];
  }
  if (game.trick.length === 0) {
    return hand;
  }
  const leadSuit = game.trick[0].card.suit;
  const matchingSuit = hand.filter((card) => card.suit === leadSuit);
  if (matchingSuit.length > 0) {
    return matchingSuit;
  }
  if (game.trump && game.trump !== "NT") {
    const trumps = hand.filter((card) => card.suit === game.trump);
    if (trumps.length > 0) {
      return trumps;
    }
  }
  return hand;
}

function botChooseCard(game: Game, playerIndex: number) {
  const legalCards = legalCardsForPlay(game, playerIndex);
  if (legalCards.length === 0) {
    return null;
  }
  if (game.trick.length === 0) {
    return legalCards.reduce((best, card) => (card.value < best.value ? card : best), legalCards[0]);
  }
  const leadSuit = game.trick[0].card.suit;
  const currentWinningCard = game.trick.reduce<Card | null>((winner, entry) => {
    if (!winner) {
      return entry.card;
    }
    return cardBeats(entry.card, winner, leadSuit, game.trump) ? entry.card : winner;
  }, null);

  let winningChoice: Card | null = null;
  legalCards.forEach((card) => {
    if (currentWinningCard && cardBeats(card, currentWinningCard, leadSuit, game.trump)) {
      if (!winningChoice || card.value < winningChoice.value) {
        winningChoice = card;
      }
    }
  });
  if (winningChoice) {
    return winningChoice;
  }
  return legalCards.reduce((worst, card) => (card.value < worst.value ? card : worst), legalCards[0]);
}

function activeBotIndex(game: Game) {
  if (game.mode !== "solo") {
    return null;
  }
  if (game.state === "bidding" && game.bidding) {
    const idx = game.bidding.currentPlayerIndex;
    return game.players[idx]?.isBot ? idx : null;
  }
  if ((game.state === "talon" || game.state === "discarding") && game.declarerIndex != null) {
    return game.players[game.declarerIndex]?.isBot ? game.declarerIndex : null;
  }
  if (game.state === "playing") {
    const idx = game.currentPlayerIndex;
    return game.players[idx]?.isBot ? idx : null;
  }
  return null;
}

function scheduleBotTurn(game: Game) {
  if (game.mode !== "solo") {
    return;
  }
  const botIndex = activeBotIndex(game);
  if (botIndex == null) {
    if (game.botTimeout) {
      clearTimeout(game.botTimeout);
      game.botTimeout = null;
    }
    return;
  }
  if (game.botTimeout) {
    clearTimeout(game.botTimeout);
    game.botTimeout = null;
  }
  game.botTimeout = setTimeout(() => {
    game.botTimeout = null;
    performBotAction(game, botIndex);
  }, BOT_THINK_DELAY);
}

function performBotAction(game: Game, botIndex: number) {
  const player = game.players[botIndex];
  if (!player || !player.isBot) {
    return;
  }
  switch (game.state) {
    case "bidding": {
      const bid = botChooseBid(game, botIndex) || "pass";
      handleBid(game, botIndex, bid);
      break;
    }
    case "talon":
      handleTakeTalon(game, botIndex);
      break;
    case "discarding": {
      const cardCodes = botChooseDiscards(game, botIndex);
      handleDiscard(game, botIndex, cardCodes);
      break;
    }
    case "playing": {
      const card = botChooseCard(game, botIndex);
      if (card) {
        handleCardPlay(game, botIndex, card.code);
      }
      break;
    }
    default:
      break;
  }
}

function sanitizeGameForPlayer(game: Game, playerIndex: number): SanitizedState {
  const players: SanitizedPlayer[] = game.players.map((p, idx) => ({
    name: p.name,
    seat: idx,
    isConnected: p.isBot ? true : Boolean(p.socketId && sockets.has(p.socketId)),
    isDeclarer: game.declarerIndex === idx,
    isBot: Boolean(p.isBot)
  }));
  const mePlayer = game.players[playerIndex];
  const hand = mePlayer ? game.hands[mePlayer.id] || [] : [];
  const biddingCurrent =
    game.state === "bidding" && game.bidding ? game.bidding.currentPlayerIndex : game.currentPlayerIndex;
  return {
    id: game.id,
    state: game.state,
    mode: game.mode,
    players,
    me: playerIndex,
    bidding: game.bidding,
    highestBid: game.bidding ? game.bidding.highestBid : null,
    currentPlayerIndex: biddingCurrent,
    declarerIndex: game.declarerIndex,
    trump: game.trump,
    trick: game.trick,
    trickLeaderIndex: game.trickLeaderIndex,
    tricksWon: game.tricksWon,
    messageLog: game.messageLog.slice(-10),
    talonCount: game.talon.length,
    hand,
    canTakeTalon: game.state === "talon" && game.declarerIndex === playerIndex,
    canDiscard: game.state === "discarding" && game.declarerIndex === playerIndex,
    availableBids: availableBids(game, playerIndex)
  };
}

function broadcastGame(game: Game) {
  game.players.forEach((player, index) => {
    if (player.isBot || !player.socketId) {
      return;
    }
    const socket = sockets.get(player.socketId);
    if (!socket) {
      return;
    }
    const payload = sanitizeGameForPlayer(game, index);
    send(socket, { type: "state", payload });
  });
  scheduleBotTurn(game);
}

function startNewDeal(game: Game) {
  ensureSoloBots(game);
  game.deck = shuffle(createDeck());
  game.talon = game.deck.splice(0, 2);
  game.hands = {};
  game.players.forEach((player) => {
    const hand = game.deck.splice(0, 10);
    game.hands[player.id] = hand;
  });
  game.bidding = {
    currentPlayerIndex: 0,
    highestBid: null,
    passesInRow: 0,
    bids: []
  };
  game.declarerIndex = null;
  game.trump = null;
  game.trick = [];
  game.trickLeaderIndex = null;
  game.tricksWon = Array(game.players.length).fill(0);
  game.currentPlayerIndex = 0;
  game.state = "bidding";
  game.messageLog.push("Nova podela karata. Počinje licitacija.");
}

function bidStrength(bidId: BidId) {
  const bid = BID_SEQUENCE.find((b) => b.id === bidId);
  return bid ? bid.strength : 0;
}

function nextPlayerIndex(index: number) {
  return (index + 1) % 3;
}

function handleBid(game: Game, playerIndex: number, bidId: BidId) {
  if (game.state !== "bidding" || !game.bidding || game.bidding.currentPlayerIndex !== playerIndex) {
    return;
  }

  if (bidId === "pass") {
    game.messageLog.push(`${game.players[playerIndex].name} kaže pas.`);
    game.bidding.bids.push({ playerIndex, bid: "pass" });
    game.bidding.passesInRow += 1;

    if (game.bidding.passesInRow >= 3 && !game.bidding.highestBid) {
      game.messageLog.push("Svi igrači su rekli pas. Nova podela.");
      startNewDeal(game);
      broadcastGame(game);
      return;
    }

    if (game.bidding.highestBid && game.bidding.passesInRow >= 2) {
      game.state = "talon";
      game.declarerIndex = game.bidding.highestBid.playerIndex;
      game.trump = game.bidding.highestBid.trump;
      game.currentPlayerIndex = game.declarerIndex;
      game.messageLog.push(
        `${game.players[game.declarerIndex].name} je pobedio u licitaciji (${game.bidding.highestBid.label}).`
      );
    } else {
      game.bidding.currentPlayerIndex = nextPlayerIndex(playerIndex);
    }
  } else {
    const bidDetails = BID_SEQUENCE.find((b) => b.id === bidId);
    if (!bidDetails) {
      return;
    }
    if (game.bidding.highestBid && bidStrength(bidId) <= game.bidding.highestBid.strength) {
      return;
    }
    game.bidding.highestBid = { ...bidDetails, playerIndex };
    game.bidding.bids.push({ playerIndex, bid: bidId });
    game.bidding.passesInRow = 0;
    game.bidding.currentPlayerIndex = nextPlayerIndex(playerIndex);
    game.messageLog.push(`${game.players[playerIndex].name} licitira ${bidDetails.label}.`);
  }

  broadcastGame(game);
}

function hasSuit(hand: Card[], suit: SuitId) {
  return hand.some((card) => card.suit === suit);
}

function cardBeats(card: Card, currentWinner: Card, leadSuit: SuitId, trump: Game["trump"]) {
  if (card.suit === trump && trump !== "NT") {
    const isWinnerTrump = currentWinner.suit === trump;
    if (!isWinnerTrump) {
      return true;
    }
    return card.value > currentWinner.value;
  }
  if (currentWinner.suit === trump && trump !== "NT") {
    return false;
  }
  if (card.suit !== leadSuit) {
    return false;
  }
  return card.value > currentWinner.value;
}

function startPlay(game: Game) {
  game.state = "playing";
  game.trick = [];
  game.trickLeaderIndex = game.declarerIndex;
  game.currentPlayerIndex = game.declarerIndex ?? 0;
  game.messageLog.push("Počinje igra.");
}

function handleCardPlay(game: Game, playerIndex: number, cardCode: string) {
  if (game.state !== "playing" || game.currentPlayerIndex !== playerIndex) {
    return;
  }
  const player = game.players[playerIndex];
  const hand = game.hands[player.id];
  const cardIndex = hand.findIndex((c) => c.code === cardCode);
  if (cardIndex === -1) {
    return;
  }
  const card = hand[cardIndex];
  const leadSuit = game.trick.length > 0 ? game.trick[0].card.suit : card.suit;
  if (game.trick.length > 0 && card.suit !== leadSuit && hasSuit(hand, leadSuit)) {
    return;
  }

  hand.splice(cardIndex, 1);
  game.trick.push({ playerIndex, card });
  game.messageLog.push(`${player.name} igra ${card.label}.`);

  if (game.trick.length === 3) {
    let winning = game.trick[0];
    for (let i = 1; i < game.trick.length; i += 1) {
      const contender = game.trick[i];
      if (cardBeats(contender.card, winning.card, game.trick[0].card.suit, game.trump)) {
        winning = contender;
      }
    }
    game.tricksWon[winning.playerIndex] += 1;
    game.currentPlayerIndex = winning.playerIndex;
    game.trickLeaderIndex = winning.playerIndex;
    game.messageLog.push(`${game.players[winning.playerIndex].name} uzima štih.`);
    game.trick = [];

    const cardsRemaining = game.players.some((p) => (game.hands[p.id] || []).length > 0);
    if (!cardsRemaining) {
      game.state = "finished";
      game.messageLog.push("Partija je završena.");
    }
  } else {
    game.currentPlayerIndex = nextPlayerIndex(playerIndex);
  }

  broadcastGame(game);
}

function handleTakeTalon(game: Game, playerIndex: number) {
  if (game.state !== "talon" || game.declarerIndex !== playerIndex || game.talon.length === 0) {
    return;
  }
  const player = game.players[playerIndex];
  const hand = game.hands[player.id];
  hand.push(...game.talon);
  game.talon = [];
  game.state = "discarding";
  game.messageLog.push(`${player.name} uzima talon.`);
  broadcastGame(game);
}

function handleDiscard(game: Game, playerIndex: number, cardCodes: string[]) {
  if (game.state !== "discarding" || game.declarerIndex !== playerIndex || !Array.isArray(cardCodes) || cardCodes.length !== 2) {
    return;
  }
  const player = game.players[playerIndex];
  const hand = game.hands[player.id];
  const cardsToDiscard: Card[] = [];

  cardCodes.forEach((code) => {
    const index = hand.findIndex((c) => c.code === code);
    if (index !== -1) {
      cardsToDiscard.push(hand.splice(index, 1)[0]);
    }
  });

  if (cardsToDiscard.length !== 2) {
    hand.push(...cardsToDiscard);
    return;
  }

  game.messageLog.push(`${player.name} odbacuje dve karte.`);
  startPlay(game);
  broadcastGame(game);
}

function resetGameAfterDisconnect(game: Game, leavingPlayer: Player) {
  game.messageLog.push(`${leavingPlayer.name} je napustio igru.`);
  game.players = game.players.filter((p) => p !== leavingPlayer);
  game.state = "waiting";
  game.bidding = null;
  game.declarerIndex = null;
  game.trump = null;
  game.talon = [];
  game.trick = [];
  game.tricksWon = Array(Math.max(game.players.length, 3)).fill(0);
  game.hands = {};
  game.currentPlayerIndex = 0;
  if (game.botTimeout) {
    clearTimeout(game.botTimeout);
    game.botTimeout = null;
  }
  if (!leavingPlayer.isBot && game.mode === "solo") {
    game.players = game.players.filter((p) => !p.isBot);
    game.mode = "multiplayer";
    game.botCounter = 0;
  }
}

function send(ws: ServerWebSocket<WSData>, message: ServerMessage) {
  try {
    ws.send(JSON.stringify(message));
  } catch (error) {
    console.error("Failed to send message", error);
  }
}

function handleJoin(ws: ServerWebSocket<WSData>, payload: ClientMessage & { type: "joinTable" }) {
  const { gameId, playerName, mode } = payload.payload;
  const sanitizedId = (gameId || "").trim().toLowerCase() || "glavna";
  const sanitizedName = (playerName || "Igrač").trim().substring(0, 20) || "Igrač";
  const sanitizedMode: GameMode = mode === "solo" ? "solo" : "multiplayer";
  const game = getGame(sanitizedId);

  const humanPlayers = game.players.filter((p) => !p.isBot);
  if (humanPlayers.length === 0) {
    game.mode = sanitizedMode;
  } else if (sanitizedMode !== game.mode) {
    send(ws, { type: "error", payload: "Ova partija je već pokrenuta u drugom režimu." });
    return;
  }

  if (game.mode === "solo" && humanPlayers.length >= 1 && ws.data.playerId && !humanPlayers.some((p) => p.id === ws.data.playerId)) {
    send(ws, { type: "error", payload: "Solo partiji se može pridružiti samo jedan igrač." });
    return;
  }

  let playerIndex = -1;
  if (ws.data.playerId) {
    playerIndex = game.players.findIndex((p) => p.id === ws.data.playerId);
  }

  if (playerIndex === -1) {
    if (game.mode === "solo" && humanPlayers.length >= 1) {
      send(ws, { type: "error", payload: "Solo partiji se može pridružiti samo jedan igrač." });
      return;
    }
    if (game.players.length >= 3) {
      send(ws, { type: "error", payload: "Ova igra je puna." });
      return;
    }
    const player: Player = {
      id: ws.data.playerId || ws.data.connectionId,
      socketId: ws.data.connectionId,
      name: sanitizedName
    };
    ws.data.playerId = player.id;
    game.players.push(player);
    playerIndex = game.players.length - 1;
    game.messageLog.push(`${sanitizedName} se priključuje igri.`);
    if (game.mode === "solo") {
      ensureSoloBots(game);
    }
    if (game.players.length === 3) {
      startNewDeal(game);
    }
  } else {
    const player = game.players[playerIndex];
    player.socketId = ws.data.connectionId;
    player.name = sanitizedName;
  }

  ws.data.gameId = game.id;
  broadcastGame(game);
}

function handleBidMessage(ws: ServerWebSocket<WSData>, payload: ClientMessage & { type: "bid" }) {
  const { gameId, bidId } = payload.payload;
  const game = games.get(gameId);
  if (!game) {
    return;
  }
  const playerIndex = game.players.findIndex((p) => p.socketId === ws.data.connectionId);
  if (playerIndex === -1) {
    return;
  }
  handleBid(game, playerIndex, bidId);
}

function handleTakeTalonMessage(ws: ServerWebSocket<WSData>, payload: ClientMessage & { type: "takeTalon" }) {
  const { gameId } = payload.payload;
  const game = games.get(gameId);
  if (!game) {
    return;
  }
  const playerIndex = game.players.findIndex((p) => p.socketId === ws.data.connectionId);
  if (playerIndex === -1) {
    return;
  }
  handleTakeTalon(game, playerIndex);
}

function handleDiscardMessage(ws: ServerWebSocket<WSData>, payload: ClientMessage & { type: "discard" }) {
  const { gameId, cardCodes } = payload.payload;
  const game = games.get(gameId);
  if (!game) {
    return;
  }
  const playerIndex = game.players.findIndex((p) => p.socketId === ws.data.connectionId);
  if (playerIndex === -1) {
    return;
  }
  handleDiscard(game, playerIndex, cardCodes);
}

function handlePlayCardMessage(ws: ServerWebSocket<WSData>, payload: ClientMessage & { type: "playCard" }) {
  const { gameId, cardCode } = payload.payload;
  const game = games.get(gameId);
  if (!game) {
    return;
  }
  const playerIndex = game.players.findIndex((p) => p.socketId === ws.data.connectionId);
  if (playerIndex === -1) {
    return;
  }
  handleCardPlay(game, playerIndex, cardCode);
}

function handleRequestNewDeal(ws: ServerWebSocket<WSData>, payload: ClientMessage & { type: "requestNewDeal" }) {
  const { gameId } = payload.payload;
  const game = games.get(gameId);
  if (!game || game.players.length !== 3) {
    return;
  }
  if (game.state !== "finished") {
    return;
  }
  game.messageLog.push("Započinje nova podela.");
  startNewDeal(game);
  broadcastGame(game);
}

function removeConnection(ws: ServerWebSocket<WSData>) {
  const { connectionId } = ws.data;
  sockets.delete(connectionId);
  games.forEach((game) => {
    const index = game.players.findIndex((p) => p.socketId === connectionId);
    if (index !== -1) {
      const leavingPlayer = game.players[index];
      resetGameAfterDisconnect(game, leavingPlayer);
      if (game.players.length === 0) {
        games.delete(game.id);
      } else {
        broadcastGame(game);
      }
    }
  });
}

function handleMessage(ws: ServerWebSocket<WSData>, raw: string | Uint8Array) {
  let data: ClientMessage;
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    data = JSON.parse(text) as ClientMessage;
  } catch (error) {
    console.error("Invalid message", error);
    send(ws, { type: "error", payload: "Neispravan format poruke." });
    return;
  }

  switch (data.type) {
    case "joinTable":
      handleJoin(ws, data);
      break;
    case "bid":
      handleBidMessage(ws, data);
      break;
    case "takeTalon":
      handleTakeTalonMessage(ws, data);
      break;
    case "discard":
      handleDiscardMessage(ws, data);
      break;
    case "playCard":
      handlePlayCardMessage(ws, data);
      break;
    case "requestNewDeal":
      handleRequestNewDeal(ws, data);
      break;
    default:
      send(ws, { type: "error", payload: "Nepoznata akcija." });
      break;
  }
}

const PORT = Number(process.env.PORT || 3000);

const server = Bun.serve<WSData>({
  port: PORT,
  async fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const upgraded = server.upgrade(req, { data: { connectionId: randomUUID() } });
      if (upgraded) {
        return new Response(null, { status: 101 });
      }
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    if (req.method === "GET") {
      const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
      const safePath = pathname.replace(/\.\.+/g, "");
      const filePath = join(clientDistRoot, safePath);
      const file = Bun.file(filePath);
      if (await file.exists()) {
        return new Response(file);
      }
      const indexFile = Bun.file(join(clientDistRoot, "index.html"));
      if (await indexFile.exists()) {
        return new Response(indexFile, { status: 200, headers: { "Content-Type": "text/html" } });
      }
    }

    return new Response("Not found", { status: 404 });
  },
  websocket: {
    open(ws) {
      sockets.set(ws.data.connectionId, ws);
      send(ws, { type: "status", payload: "Povezano sa serverom." });
    },
    message(ws, message) {
      handleMessage(ws, message);
    },
    close(ws) {
      removeConnection(ws);
    },
    error(ws) {
      removeConnection(ws);
    }
  }
});

console.log(`Preferans server (Bun) je pokrenut na portu ${server.port}`);
