const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

let myColor = null;
let currentState = null;
let selectedSquare = null;
let premove = null;
let pendingPromotion = null;
let viewIndex = 0;

let reviewMode = false;
let analysisSteps = [];
let reviewIndex = 0;

// Săgeți desenate cu click dreapta
let userArrows = [];
let arrowStartSq = null;

const SOUND_FILES = {
    move: "/static/sounds/move-self.mp3",
    capture: "/static/sounds/capture.mp3",
    castle: "/static/sounds/castle.mp3",
    promote: "/static/sounds/promote.mp3",
    "game-end": "/static/sounds/game-end.mp3",
};

const audioCache = {};

function playSound(kind) {
    const src = SOUND_FILES[kind];
    if (!src) return;

    if (!audioCache[kind]) {
        audioCache[kind] = new Audio(src);
    }

    const clip = audioCache[kind].cloneNode();
    clip.volume = 0.7;
    clip.play().catch(() => { });
}

function detectMoveSound(prevState, prevPos, newState) {
    if (!prevState || !newState.moves) return null;
    if (newState.moves.length <= prevState.moves.length) return null;

    if (newState.status === "checkmate" || newState.status === "draw") {
        return "game-end";
    }

    const lastUci = newState.moves[newState.moves.length - 1];
    const fromSq = lastUci.slice(0, 2);
    const toSq = lastUci.slice(2, 4);
    const movedPiece = prevPos[fromSq];

    if (lastUci.length === 5) {
        return "promote";
    }

    if (
        (movedPiece === "wK" || movedPiece === "bK") &&
        Math.abs(fromSq.charCodeAt(0) - toSq.charCodeAt(0)) === 2
    ) {
        return "castle";
    }

    const isEnPassant =
        movedPiece && movedPiece[1] === "P" && fromSq[0] !== toSq[0] && !prevPos[toSq];

    if (prevPos[toSq] || isEnPassant) {
        return "capture";
    }

    return "move";
}

const board = Chessboard("board", {
    draggable: true,
    position: "start",
    pieceTheme: "https://chessboardjs.com/img/chesspieces/wikipedia/{piece}.png",
    onDragStart: onDragStart,
    onDrop: onDrop,

});


window.addEventListener("resize", () => {
    board.resize();
    renderBoardEffects();
    renderArrows();
});

function isLivePosition() {
    if (reviewMode || !currentState || !currentState.fens) return false;
    return viewIndex === currentState.fens.length - 1;
}

function isGameOver() {
    return currentState && (currentState.status === "checkmate" || currentState.status === "draw");
}

function getLegalTargets(fromSquare) {
    if (!currentState || !currentState.legal_moves) return [];
    const targets = new Set();
    for (const uci of currentState.legal_moves) {
        if (uci.startsWith(fromSquare)) {
            targets.add(uci.slice(2, 4));
        }
    }
    return Array.from(targets);
}
function isPromotionMove(fromSq, toSq) {
    if (!currentState || !currentState.legal_moves) return false;
    const prefix = fromSq + toSq;
    return currentState.legal_moves.some(
        (uci) => uci.length === 5 && uci.startsWith(prefix)
    );
}

function openPromotionMenu(fromSq, toSq) {
    pendingPromotion = { from: fromSq, to: toSq };
    const color = myColor === "white" ? "w" : "b";
    const base = "https://chessboardjs.com/img/chesspieces/wikipedia/";

    document.getElementById("promo-q").src = `${base}${color}Q.png`;
    document.getElementById("promo-r").src = `${base}${color}R.png`;
    document.getElementById("promo-b").src = `${base}${color}B.png`;
    document.getElementById("promo-n").src = `${base}${color}N.png`;

    document.getElementById("promo-modal").classList.remove("hidden");
}

function closePromotionMenu(restoreBoard = false) {
    pendingPromotion = null;
    document.getElementById("promo-modal").classList.add("hidden");
    if (restoreBoard && currentState) {
        board.position(currentState.fen, false);
        renderBoardEffects();
    }
}

function getReviewUci(step) {
    if (step && step.uci) return step.uci;
    if (reviewIndex > 0 && currentState && currentState.moves) {
        return currentState.moves[reviewIndex - 1] || null;
    }
    return null;
}

// Verifică forma mișcării piesei pentru premove (ignorând piesele din cale)
function isValidPremove(piece, from, to) {
    if (!piece || from === to) return false;
    const fromCol = from.charCodeAt(0) - 97;
    const fromRow = parseInt(from[1], 10);
    const toCol = to.charCodeAt(0) - 97;
    const toRow = parseInt(to[1], 10);

    const df = Math.abs(toCol - fromCol);
    const dr = toRow - fromRow;
    const adr = Math.abs(dr);
    const type = piece[1];

    if (type === "P") {
        const dir = piece[0] === "w" ? 1 : -1;
        const startRow = piece[0] === "w" ? 2 : 7;
        if (dr === dir && df <= 1) return true;
        if (fromRow === startRow && dr === 2 * dir && df === 0) return true;
        return false;
    }
    if (type === "N") return (df === 1 && adr === 2) || (df === 2 && adr === 1);
    if (type === "B") return df === adr;
    if (type === "R") return df === 0 || adr === 0;
    if (type === "Q") return df === 0 || adr === 0 || df === adr;
    if (type === "K") {
        if (df <= 1 && adr <= 1) return true;
        if (adr === 0 && df === 2 && (from === "e1" || from === "e8")) return true;
        return false;
    }
    return false;
}

function clearSelection() {
    selectedSquare = null;
    renderBoardEffects();
}

function clearArrows() {
    if (userArrows.length === 0) return;
    userArrows = [];
    renderArrows();
}

function getSquareCenter(sq) {
    const svg = document.getElementById("arrow-overlay");
    const sqEl = document.querySelector(`#board .square-${sq}`);
    if (!svg || !sqEl) return null;

    const svgRect = svg.getBoundingClientRect();
    const r = sqEl.getBoundingClientRect();
    return {
        x: r.left - svgRect.left + r.width / 2,
        y: r.top - svgRect.top + r.height / 2,
    };
}

function drawArrow(layer, fromSq, toSq, color, markerId) {
    const from = getSquareCenter(fromSq);
    const to = getSquareCenter(toSq);
    if (!from || !to) return;

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;

    const ux = dx / len;
    const uy = dy / len;

    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", from.x);
    line.setAttribute("y1", from.y);
    line.setAttribute("x2", to.x - ux * 14);
    line.setAttribute("y2", to.y - uy * 14);
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", "10");
    line.setAttribute("stroke-linecap", "round");
    line.setAttribute("marker-end", `url(#${markerId})`);
    layer.appendChild(line);
}

function renderArrows() {
    const layer = document.getElementById("arrows-layer");
    layer.innerHTML = "";

    // Săgeată verde pentru cea mai bună mutare în modul de analiză
    if (reviewMode) {
        const step = analysisSteps[reviewIndex];
        const uci = getReviewUci(step);
        if (step && step.best_move && step.best_move !== uci) {
            drawArrow(
                layer,
                step.best_move.slice(0, 2),
                step.best_move.slice(2, 4),
                "#2ecc71",
                "arrowhead-green"
            );
        }
    }

    // Săgețile portocalii desenate de jucător cu click dreapta
    for (const arrow of userArrows) {
        drawArrow(layer, arrow.from, arrow.to, "#ffaa00", "arrowhead");
    }
}

function updateMoveCounter(index, total) {
    const el = document.getElementById("move-counter");
    if (total === 0) {
        el.textContent = "Start";
    } else if (index === 0) {
        el.textContent = `Start / ${total}`;
    } else {
        el.textContent = `Mutarea ${index} / ${total}`;
    }
}

const REVIEW_COLORS = {
    best: "rgba(130, 205, 71, 0.72)",
    good: "rgba(168, 208, 141, 0.65)",
    inaccuracy: "rgba(241, 196, 15, 0.65)",
    mistake: "rgba(230, 126, 34, 0.68)",
    blunder: "rgba(231, 76, 60, 0.72)",
};

function renderBoardEffects() {
    const $squares = $("#board .square-55d63");
    $squares.removeClass("sq-selected sq-last-move sq-check sq-premove");
    $squares.css("box-shadow", "");
    $squares.find(".move-dot, .capture-ring").remove();

    if (reviewMode) {
        const step = analysisSteps[reviewIndex];
        const uci = getReviewUci(step);
        if (step && uci && uci.length >= 4) {
            const key = (step.label || "").toLowerCase().trim();
            const color = REVIEW_COLORS[key] || "rgba(255, 255, 51, 0.45)";
            const fromSq = uci.slice(0, 2).toLowerCase();
            const toSq = uci.slice(2, 4).toLowerCase();
            $(`#board .square-${fromSq}`).css("box-shadow", `inset 0 0 0 100px ${color}`);
            $(`#board .square-${toSq}`).css("box-shadow", `inset 0 0 0 100px ${color}`);
        }
        return;
    }

    if (!currentState) return;

    if (viewIndex > 0 && currentState.moves && currentState.moves[viewIndex - 1]) {
        const uci = currentState.moves[viewIndex - 1];
        $(`#board .square-${uci.slice(0, 2)}`).addClass("sq-last-move");
        $(`#board .square-${uci.slice(2, 4)}`).addClass("sq-last-move");
    }

    if (!isLivePosition()) return;

    if (premove) {
        $(`#board .square-${premove.from}`).addClass("sq-premove");
        $(`#board .square-${premove.to}`).addClass("sq-premove");
    }

    if (currentState.status === "check" || currentState.status === "checkmate") {
        const kingCode = currentState.turn === "white" ? "wK" : "bK";
        const pos = board.position();
        for (const [sq, piece] of Object.entries(pos)) {
            if (piece === kingCode) {
                $(`#board .square-${sq}`).addClass("sq-check");
                break;
            }
        }
    }

    if (selectedSquare) {
        $(`#board .square-${selectedSquare}`).addClass("sq-selected");

        if (currentState.turn === myColor) {
            const pos = board.position();
            const targets = getLegalTargets(selectedSquare);

            for (const targetSq of targets) {
                const $sq = $(`#board .square-${targetSq}`);
                if (pos[targetSq]) {
                    $sq.append('<div class="capture-ring"></div>');
                } else {
                    $sq.append('<div class="move-dot"></div>');
                }
            }
        }
    }
}

function showHistoryStep(index) {
    if (!currentState || !currentState.fens) return;
    const maxIndex = currentState.fens.length - 1;
    viewIndex = Math.max(0, Math.min(maxIndex, index));

    selectedSquare = null;
    clearArrows();
    board.position(currentState.fens[viewIndex], false);
    updateMoveCounter(viewIndex, maxIndex);
    renderBoardEffects();
}

function trySendMove(fromSq, toSq) {
    const targets = getLegalTargets(fromSq);
    if (!targets.includes(toSq)) return false;

    if (isPromotionMove(fromSq, toSq)) {
        openPromotionMenu(fromSq, toSq);
        clearSelection();
        return true;
    }

    ws.send(JSON.stringify({ type: "move", move: fromSq + toSq }));
    clearSelection();
    return true;
}

function trySetPremove(fromSq, toSq) {
    const piece = board.position()[fromSq];
    if (isValidPremove(piece, fromSq, toSq)) {
        premove = { from: fromSq, to: toSq };
        selectedSquare = null;
        renderBoardEffects();
        return true;
    }
    premove = null;
    selectedSquare = null;
    renderBoardEffects();
    return false;
}

function onDragStart(source, piece) {
    clearArrows();
    if (!isLivePosition() || !myColor || !currentState || isGameOver()) return false;

    const isOwnPiece =
        (myColor === "white" && piece.startsWith("w")) ||
        (myColor === "black" && piece.startsWith("b"));

    // E rândul tău -> mutare normală
    if (currentState.turn === myColor) {
        if (!isOwnPiece) {
            if (selectedSquare) {
                trySendMove(selectedSquare, source);
            }
            clearSelection();
            return false;
        }

        selectedSquare = source;
        renderBoardEffects();
        return true;
    }

    // Nu e rândul tău -> premove
    if (!isOwnPiece) {
        if (selectedSquare) {
            trySetPremove(selectedSquare, source);
        } else if (premove) {
            premove = null;
            renderBoardEffects();
        }
        return false;
    }

    selectedSquare = source;
    renderBoardEffects();
    return true;
}

function onDrop(source, target) {
    if (source === target) {
        return "snapback";
    }

    // E rândul tău -> mutare normală
    if (currentState && currentState.turn === myColor) {
        if (trySendMove(source, target)) {
            return;
        }
        clearSelection();
        return "snapback";
    }

    // Nu e rândul tău -> salvează premove și păstrează piesa pe poziția reală
    trySetPremove(source, target);
    setTimeout(renderBoardEffects, 0);
    return "snapback";
}

// Click stânga pe pătrat gol
$("#board").on("click", ".square-55d63", function () {
    clearArrows();
    if (!isLivePosition() || !currentState || isGameOver()) return;

    const targetSq = $(this).attr("data-square");
    if (!targetSq || board.position()[targetSq]) return;

    if (!selectedSquare) {
        if (premove) {
            premove = null;
            renderBoardEffects();
        }
        return;
    }

    if (currentState.turn === myColor) {
        if (!trySendMove(selectedSquare, targetSq)) {
            clearSelection();
        }
    } else {
        trySetPremove(selectedSquare, targetSq);
    }
});

// Interceptează click dreapta ÎNAINTE să ajungă la chessboard.js (ca să nu mute piesa)
document.getElementById("board").addEventListener(
    "mousedown",
    (e) => {
        if (e.button === 2) {
            e.stopPropagation();
            const sqEl = e.target.closest(".square-55d63");
            arrowStartSq = sqEl ? sqEl.getAttribute("data-square") : null;
        }
    },
    true
);

$("#board").on("contextmenu", (e) => e.preventDefault());

document.addEventListener("mouseup", (e) => {
    if (e.button !== 2 || !arrowStartSq) return;

    const el = document.elementFromPoint(e.clientX, e.clientY);
    const sqEl = el ? el.closest(".square-55d63") : null;
    const endSq = sqEl ? sqEl.getAttribute("data-square") : null;

    if (endSq && endSq !== arrowStartSq) {
        const existingIdx = userArrows.findIndex(
            (a) => a.from === arrowStartSq && a.to === endSq
        );
        if (existingIdx >= 0) {
            userArrows.splice(existingIdx, 1);
        } else {
            userArrows.push({ from: arrowStartSq, to: endSq });
        }
        renderArrows();
    } else if (premove) {
        // Click dreapta simplu anulează premove-ul
        premove = null;
        renderBoardEffects();
    }

    arrowStartSq = null;
});

function updateEvalBar(cp, text) {
    const percent = Math.max(5, Math.min(95, 50 + (cp / 1000) * 50));
    document.getElementById("eval-fill").style.height = `${percent}%`;
    document.getElementById("eval-text").textContent = text;
}

function formatMoves(moves) {
    if (!moves || moves.length === 0) return "-";

    const lines = [];
    for (let i = 0; i < moves.length; i += 2) {
        const round = i / 2 + 1;
        const whiteMove = moves[i];
        const blackMove = moves[i + 1] || "";
        lines.push(`${round}. ${whiteMove}${blackMove ? "   " + blackMove : ""}`);
    }
    return lines.join("\n");
}

function updateUI(state) {
    const prevState = currentState;
    const prevPos = board.position();
    const soundKind = detectMoveSound(prevState, prevPos, state);

    currentState = state;
    selectedSquare = null;
    clearArrows();

    if (soundKind) {
        playSound(soundKind);
    }

    // Dacă tocmai s-a resetat partida, ieșim automat din analiză / promovare
    if (prevState && prevState.moves.length > 0 && state.moves.length === 0) {
        if (reviewMode) exitReview();
        closePromotionMenu(false);
    }

    if (state.moves.length === 0 || isGameOver()) {
        premove = null;
    }

    const maxIndex = state.fens ? state.fens.length - 1 : 0;
    viewIndex = maxIndex;

    if (!reviewMode) {
        board.position(state.fen, false);
        updateMoveCounter(viewIndex, maxIndex);
        renderBoardEffects();
    }

    const colorLabel = myColor === "white" ? "Alb" : "Negru";
    document.getElementById("player-info").textContent = `Joci cu: ${colorLabel}`;

    const statusEl = document.getElementById("status");
    if (state.status === "checkmate") {
        const winner = state.winner === "white" ? "Albul" : "Negrul";
        statusEl.textContent = `Șah-mat! A câștigat ${winner}.`;
    } else if (state.status === "draw") {
        statusEl.textContent = "Remiză!";
    } else if (state.players_connected < 2) {
        statusEl.textContent = "Se așteaptă al doilea jucător...";
    } else {
        const turnText = state.turn === myColor ? "E rândul tău!" : "Rândul adversarului...";
        const checkText = state.status === "check" ? " (ȘAH!)" : "";
        statusEl.textContent = turnText + checkText;
    }

    // Afișare mutări numerotate pe runde (1. alb   negru)
    const movesEl = document.getElementById("moves");
    movesEl.textContent = formatMoves(state.moves);
    movesEl.scrollTop = movesEl.scrollHeight;

    // Starea butonului de Meci nou
    const resetBtn = document.getElementById("reset-btn");
    resetBtn.classList.remove("rematch-incoming");

    if (state.rematch_requested_by && state.rematch_requested_by !== myColor) {
        resetBtn.textContent = "Accepți meci nou?";
        resetBtn.classList.add("rematch-incoming");
    } else if (state.rematch_requested_by === myColor) {
        resetBtn.textContent = "Cerere trimisă...";
    } else {
        resetBtn.textContent = "Meci nou";
    }

    // Execută premove-ul automat dacă tocmai a venit rândul tău și mutarea e legală
    if (!reviewMode && premove && state.turn === myColor && !isGameOver()) {
        const pm = premove;
        premove = null;
        renderBoardEffects();
        if (getLegalTargets(pm.from).includes(pm.to)) {
            ws.send(JSON.stringify({ type: "move", move: pm.from + pm.to }));
        }
    }
}
function showReviewStep(index) {
    reviewIndex = Math.max(0, Math.min(analysisSteps.length - 1, index));
    const step = analysisSteps[reviewIndex];
    const uci = getReviewUci(step);

    userArrows = [];
    board.position(step.fen, false);
    updateMoveCounter(reviewIndex, analysisSteps.length - 1);
    renderBoardEffects();
    renderArrows();
    updateEvalBar(step.eval_cp, step.eval_text);

    const moveEl = document.getElementById("review-move");
    const bestEl = document.getElementById("review-best");

    if (step.move_number === 0) {
        moveEl.textContent = "Poziția de start";
        bestEl.textContent = "";
    } else {
        moveEl.innerHTML =
            `Mutarea ${step.move_number} (${step.player}): <strong>${step.san}</strong>` +
            `<span class="badge badge-${step.label}">${step.label}</span>`;

        if (step.best_move && step.best_move !== uci) {
            bestEl.textContent = `Cea mai bună mutare era: ${step.best_move} | Eval: ${step.eval_text}`;
        } else {
            bestEl.textContent = `Ai jucat cea mai bună mutare! | Eval: ${step.eval_text}`;
        }
    }
}

function exitReview() {
    reviewMode = false;
    document.getElementById("review-panel").classList.add("hidden");
    updateEvalBar(0, "0.0");
    renderArrows();
    if (currentState) {
        showHistoryStep(currentState.fens.length - 1);
    }
}

function navigateTo(target) {
    if (reviewMode) {
        const oldIdx = reviewIndex;
        const max = analysisSteps.length - 1;
        if (target === "first") showReviewStep(0);
        else if (target === "prev") showReviewStep(reviewIndex - 1);
        else if (target === "next") showReviewStep(reviewIndex + 1);
        else if (target === "last") showReviewStep(max);
        if (reviewIndex !== oldIdx) playSound("move");
    } else if (currentState && currentState.fens) {
        const oldIdx = viewIndex;
        const max = currentState.fens.length - 1;
        if (target === "first") showHistoryStep(0);
        else if (target === "prev") showHistoryStep(viewIndex - 1);
        else if (target === "next") showHistoryStep(viewIndex + 1);
        else if (target === "last") showHistoryStep(max);
        if (viewIndex !== oldIdx) playSound("move");
    }
}
ws.onmessage = (event) => {
    const data = JSON.parse(event.data);

    if (data.type === "full") {
        document.getElementById("status").textContent = data.message;
        return;
    }

    if (data.type === "init") {
        myColor = data.color;
        board.orientation(myColor);
        renderBoardEffects();
        renderArrows();
    }

    if (data.type === "state") {
        updateUI(data);
    }
};


document.getElementById("analyze-btn").addEventListener("click", async () => {
    const btn = document.getElementById("analyze-btn");
    btn.disabled = true;
    btn.textContent = "Se analizează...";

    try {
        const res = await fetch("/analyze", { method: "POST" });
        const data = await res.json();

        if (data.error) {
            alert(data.error);
            return;
        }

        reviewMode = true;
        selectedSquare = null;
        premove = null;
        analysisSteps = data.steps;
        document.getElementById("white-acc").textContent = data.white_accuracy;
        document.getElementById("black-acc").textContent = data.black_accuracy;
        document.getElementById("review-panel").classList.remove("hidden");
        showReviewStep(0);
    } catch (err) {
        alert("Eroare la analiză. Verifică terminalul serverului.");
    } finally {
        btn.disabled = false;
        btn.textContent = "Analizează partida";
    }
});

document.getElementById("first-btn").addEventListener("click", () => navigateTo("first"));
document.getElementById("prev-btn").addEventListener("click", () => navigateTo("prev"));
document.getElementById("next-btn").addEventListener("click", () => navigateTo("next"));
document.getElementById("last-btn").addEventListener("click", () => navigateTo("last"));
document.getElementById("exit-review-btn").addEventListener("click", exitReview);

document.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") navigateTo("prev");
    if (e.key === "ArrowRight") navigateTo("next");
});
document.querySelectorAll(".promo-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
        if (!pendingPromotion) return;
        const piece = btn.getAttribute("data-piece");
        const moveUci = pendingPromotion.from + pendingPromotion.to + piece;
        closePromotionMenu(false);
        ws.send(JSON.stringify({ type: "move", move: moveUci }));
    });
});

document.getElementById("promo-cancel").addEventListener("click", () => {
    closePromotionMenu(true);
});

document.getElementById("reset-btn").addEventListener("click", () => {
    ws.send(JSON.stringify({ type: "reset" }));
});