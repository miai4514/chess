import math
import os
import shutil
import chess
import chess.engine


def find_stockfish():
    if os.path.exists("stockfish.exe"):
        return "./stockfish.exe"
    if os.path.exists("/usr/games/stockfish"):
        return "/usr/games/stockfish"
    found = shutil.which("stockfish")
    if found:
        return found
    raise FileNotFoundError("Nu am găsit Stockfish. Pune stockfish.exe lângă main.py.")


def clamp(value, low=-1000, high=1000):
    return max(low, min(high, value))


def evaluate_position(engine, board, depth=12):
    info = engine.analyse(board, chess.engine.Limit(depth=depth))
    score = info["score"].white()
    cp = score.score(mate_score=10000)

    if score.is_mate():
        m = score.mate()
        if m == 0:
            text = "Mat"
        elif m > 0:
            text = f"M{m}"
        else:
            text = f"-M{abs(m)}"
    else:
        text = f"{cp / 100:+.2f}"

    pv = info.get("pv")
    best_move = pv[0].uci() if pv else None
    return cp, text, best_move


def classify_move(loss, is_best):
    if is_best or loss <= 20:
        return "Best"
    if loss <= 60:
        return "Good"
    if loss <= 120:
        return "Inaccuracy"
    if loss <= 250:
        return "Mistake"
    return "Blunder"


def calc_accuracy(losses):
    if not losses:
        return 100.0
    avg_loss = sum(losses) / len(losses)
    return round(100 * math.exp(-0.004 * avg_loss), 1)


def analyze_game(moves, depth=12):
    if not moves:
        return {"error": "Nu există mutări de analizat."}

    engine = chess.engine.SimpleEngine.popen_uci(find_stockfish())
    board = chess.Board()

    try:
        prev_cp, prev_text, prev_best = evaluate_position(engine, board, depth)

        steps = [
            {
                "move_number": 0,
                "san": "Start",
                "uci": None,
                "fen": board.fen(),
                "eval_cp": clamp(prev_cp),
                "eval_text": prev_text,
                "label": None,
                "best_move": None,
                "player": None,
            }
        ]

        white_losses = []
        black_losses = []

        for idx, uci in enumerate(moves, start=1):
            mover_is_white = board.turn == chess.WHITE
            best_before = prev_best
            cp_before = clamp(prev_cp)

            move = chess.Move.from_uci(uci)
            san = board.san(move)
            board.push(move)

            cp_after_raw, text_after, next_best = evaluate_position(engine, board, depth)
            cp_after = clamp(cp_after_raw)

            if mover_is_white:
                loss = max(0, cp_before - cp_after)
                white_losses.append(loss)
            else:
                loss = max(0, cp_after - cp_before)
                black_losses.append(loss)

            is_best = uci == best_before
            label = classify_move(loss, is_best)

            steps.append(
                {
                    "move_number": idx,
                    "san": san,
                    "uci": uci,
                    "fen": board.fen(),
                    "eval_cp": cp_after,
                    "eval_text": text_after,
                    "label": label,
                    "best_move": best_before,
                    "player": "Alb" if mover_is_white else "Negru",
                }
            )

            prev_cp = cp_after_raw
            prev_best = next_best

        return {
            "white_accuracy": calc_accuracy(white_losses),
            "black_accuracy": calc_accuracy(black_losses),
            "steps": steps,
        }
    finally:
        engine.quit()