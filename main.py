import chess
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from analyzer import analyze_game

app = FastAPI()
app.mount("/static", StaticFiles(directory="static"), name="static")

board = chess.Board()
moves = []
fens = [board.fen()]
players = {"white": None, "black": None}
rematch_requested_by = None


def get_game_state():
    if board.is_checkmate():
        status = "checkmate"
        winner = "black" if board.turn == chess.WHITE else "white"
    elif (
        board.is_stalemate()
        or board.is_insufficient_material()
        or board.can_claim_draw()
    ):
        status = "draw"
        winner = None
    elif board.is_check():
        status = "check"
        winner = None
    else:
        status = "ongoing"
        winner = None

    return {
        "type": "state",
        "fen": board.fen(),
        "fens": fens,
        "moves": moves,
        "legal_moves": [m.uci() for m in board.legal_moves],
        "turn": "white" if board.turn == chess.WHITE else "black",
        "status": status,
        "winner": winner,
        "players_connected": sum(1 for p in players.values() if p is not None),
        "rematch_requested_by": rematch_requested_by,
    }


async def broadcast(message: dict):
    for ws in list(players.values()):
        if ws is not None:
            try:
                await ws.send_json(message)
            except Exception:
                pass


@app.get("/")
async def index():
    return FileResponse("static/index.html")


@app.post("/analyze")
async def analyze():
    if not moves:
        return {"error": "Nu există mutări de analizat încă."}
    return analyze_game(moves)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    global rematch_requested_by
    await ws.accept()

    if players["white"] is None:
        color = "white"
    elif players["black"] is None:
        color = "black"
    else:
        await ws.send_json({"type": "full", "message": "Meciul are deja 2 jucători."})
        await ws.close()
        return

    players[color] = ws
    await ws.send_json({"type": "init", "color": color})
    await broadcast(get_game_state())

    try:
        while True:
            data = await ws.receive_json()

            if data.get("type") == "move":
                state = get_game_state()
                if color != state["turn"] or state["status"] in ("checkmate", "draw"):
                    await ws.send_json(state)
                    continue

                uci = data.get("move", "")
                move = None
                try:
                    candidate = chess.Move.from_uci(uci)
                    if candidate in board.legal_moves:
                        move = candidate
                    else:
                        promo = chess.Move.from_uci(uci + "q")
                        if promo in board.legal_moves:
                            move = promo
                except ValueError:
                    pass

                if move is not None:
                    rematch_requested_by = None
                    board.push(move)
                    moves.append(move.uci())
                    fens.append(board.fen())
                    await broadcast(get_game_state())
                else:
                    await ws.send_json(state)

            elif data.get("type") == "reset":
                connected_count = sum(1 for p in players.values() if p is not None)

                if connected_count < 2:
                    board.reset()
                    moves.clear()
                    fens.clear()
                    fens.append(board.fen())
                    rematch_requested_by = None
                elif rematch_requested_by is None:
                    rematch_requested_by = color
                elif rematch_requested_by == color:
                    rematch_requested_by = None
                else:
                    board.reset()
                    moves.clear()
                    fens.clear()
                    fens.append(board.fen())
                    rematch_requested_by = None

                await broadcast(get_game_state())

    except WebSocketDisconnect:
        players[color] = None
        if rematch_requested_by == color:
            rematch_requested_by = None
        await broadcast(get_game_state())