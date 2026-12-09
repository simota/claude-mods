# 認証情報マスクの監査: 過去の修正を性質テストに、暗黙の不変条件を証明か反例に

対象: 共有マスカー `mods/zukan/hooks/mask.ts`（所有）と同一コピー 7 つ（sandbox-lens, side-effect-ledger,
artifact-shelf, browser-cam, stack-dock, rule-promote, handoff）、その呼び出し箇所、journey-trace と browser-cam
自身のマスク処理。リポジトリ全体のバグ（166 コミット）は対象外であり、ここで「全バグ」と言うのは下の母集団に限る。

## 1. 達成条件と判定

| 到達目標 | 判定方法 | 結果 |
| --- | --- | --- |
| C: 記録されたマスク修正をすべて性質テストにする | 各性質が修正直前の出荷版で失敗し、修正版と HEAD で成立する | 欠陥 53 件すべてで達成。ほかに handoff-capsule の修正 2 コミットは対象コード削除で適用外 |
| D: 暗黙の不変条件を証明・有界検査・反例に分類する | 証明は変異体で失敗しうることも確認、反例は再現入力を固定 | I1–I7（下表） |
| 見つかった実欠陥を直す | 修正前に失敗・修正後に成立する性質がある | M31–M34 を修正 |
| 既存の挙動を壊さない | `bun run check`（全 mod の validate と test、portable テスト） | 全 PASS（最終実行の記録は PR に） |

## 2. 母集団（C）の作り方

キーワード検索だけに頼らず、2 つの集合の和を全件読んで分類した。

1. マスクに関わるファイルを変えたコミット:
   `git log --all -- 'mods/*/hooks/mask.ts' mods/sandbox-lens/hooks/parse.ts mods/journey-trace/hooks/journey.ts mods/journey-trace/hooks/register.tsx mods/browser-cam/hooks/cam.ts 'mods/handoff-capsule/*'`（33 件）
2. メッセージにマスク関連語を含むコミット:
   `git log -i -E --grep='mask|credential|secret|redact|password|token|伏せ'`（28 件、本変更の 2 件を除く）

読んだ結果、マスクの欠陥を直したものは次の通り。新規追加（6869acd, 5155c8d, 75bd7ea, 7d279ba）、
性能だけの変更（21086d4, 56a33d5, 46ad6ad）、マスクと無関係の修正（9279bf6 ほか）は母集団に入れない。

| 区分 | 修正コミット | 欠陥 ID | 性質テスト | 検出力 |
| --- | --- | --- | --- | --- |
| マスカー本体 | 8c4db4d | M01 | `tests/credential-mask.history.test.ts` | v0 で失敗 / v1 以降で成立 |
| 〃 | 102d2fc | M02–M11 | 〃 | v1 で失敗 / v2 で成立 |
| 〃 | 7e20bbe | M12–M16 | 〃 | v2 で失敗 / v3 で成立 |
| 〃 | 908e3b2 | M17–M21 | 〃 | v3 で失敗 / v4 で成立 |
| 〃 | 3bdad73 | M22–M24 | 〃 | v4 で失敗 / v5 で成立 |
| 〃 | 4ef2ec7 | M25–M30 | 〃 | v5 で失敗 / v6 で成立 |
| 〃（本変更） | 本 PR | M31–M34 | 〃 | v6 で失敗 / HEAD で成立 |
| journey-trace | 446b17f | J01–J04 | `tests/credential-mask.callsites.test.ts` | j0 で失敗 / j1 で成立 |
| 〃 | be8c953 | J05–J10 | 〃 | j1 で失敗 / j2 で成立（J09, J10 は j1 が持ち込んだ過剰マスク） |
| browser-cam | ae5ef65 | B01–B03 | 〃 | c0 で失敗 / HEAD で成立 |
| 呼び出し箇所 zukan | c716291 | Z1 | `mods/zukan/tests/masking.test.ts` | 直前で 0/3、修正で 3/3 |
| 呼び出し箇所 artifact-shelf | 175995b | A1 | `mods/artifact-shelf/tests/masking.test.ts` | 直前で 0/6、修正で 3/6（残り 3 は A2） |
| 〃 | 4e95b56 | A2 | 〃 | 直前で 3/6、修正で 6/6 |
| 呼び出し箇所 stack-dock | 5d5a52a | S1（実行中の行） | `mods/stack-dock/tests/masking.test.ts` | 直前で失敗、修正で成立 |
| 〃 | 4ef2ec7 | S2（切り詰め前のマスク、例外） | 〃 | 直前で失敗、修正で成立 |
| 呼び出し箇所 journey-trace | be8c953 | JR1（ページ URL の状態） | `mods/journey-trace/tests/masking.test.ts` | 直前で 0/3、修正で 3/3 |
| handoff-capsule | 7c48a18, fe8421c | — | なし | 適用外: mod は 9f70ec1 で削除済み |

件数: M 34 + J 10 + B 3 + Z1, A1, A2, S1, S2, JR1 の 6 = 53 の性質（修正コミット単位では 16 コミット）。
handoff-capsule の 2 件は、対象コードが現在ないため性質を作れない（未対応ではなく適用外）。

M30–M34 の再現例は性質が縮小で見つけたもの（`exampleSource: 'derived'`）。M30 は 4ef2ec7 のテストの例が v5 でも
通ってしまったため、同じ修正が閉じた欠陥を性質から再導出した。それ以外の M は修正コミットのテストの例そのもの。

### 再実行

```sh
bun install                                    # fast-check 4.11.0 を含む
sh audit/credential-mask/extract-history.sh    # 出荷版を git から取り出し MANIFEST の sha256 と照合
bun test ./tests/credential-mask.history.test.ts ./tests/credential-mask.callsites.test.ts
bun run audit/credential-mask/matrix.ts 300    # 全欠陥 × 全版の表を matrix.json に
# 呼び出し箇所: 修正直前の mod の木で今の性質テストを走らせる（current は今の mask.ts を重ねて呼び出し箇所だけを試す）
sh audit/credential-mask/callsite-detect.sh stack-dock 5d5a52a^      # 失敗するはず
sh audit/credential-mask/callsite-detect.sh stack-dock 5d5a52a       # 実行中の行の性質だけ成立
sh audit/credential-mask/callsite-detect.sh stack-dock 4ef2ec7^      # 起動出力の性質が失敗
sh audit/credential-mask/callsite-detect.sh stack-dock 4ef2ec7       # 全部成立
sh audit/credential-mask/callsite-detect.sh zukan c716291^ ; sh audit/credential-mask/callsite-detect.sh zukan c716291
sh audit/credential-mask/callsite-detect.sh artifact-shelf 175995b^ ; sh audit/credential-mask/callsite-detect.sh artifact-shelf 4e95b56
sh audit/credential-mask/callsite-detect.sh journey-trace be8c953^ ; sh audit/credential-mask/callsite-detect.sh journey-trace be8c953
```

seed はすべて 20261209。mod 内のテストは境界規則（mod 外を import しない）のため fast-check を使えず、
`credential-cases.ts`（zukan 所有、`scripts/check-copies.sh` で同一性を検査）の seed 付き生成器を使う。

## 3. 不変条件（D）

| ID | 不変条件 | 証拠の分類 | 根拠 |
| --- | --- | --- | --- |
| I1a | word 読みの値の終わり（NAME=, --option, -u, Authorization）が POSIX のシェル語の終わりと一致する | **形式証明済み（モデル）** | `proveModel()`: 走査をモデル化した有限機械と、シェル語の正規表現から作った自動機械の積を到達可能な 8 対すべてで調べ、任意長で一致。2 つの変異体は最短反例付きで反証される |
| I1b | 同上、実装そのもの | **有界検査で確認** | `checkWords(maskedOf, n)`: 8 文字種 × 長さ ≤ 6 × 5 文脈、契約内 611,490 入力で不一致 0（v1–v5 は 306,474〜501,043 件不一致）。テストでは n ≤ 4（11,280 入力） |
| I1c | 引用符が閉じない行でも、引用符を無視した語の中の秘密は残らない | **有界検査で確認** | 同じ網羅で契約外 886,475 入力、漏れ 0（v1–v5 は 65,724〜99,520 件） |
| I2 | 出力は入力の一部を `***` に置き換えたものに限る（足すのは閉じ引用符だけ） | テストで確認 | fast-check 3,000 件 |
| I3 | 公開の語だけの行は変わらない | テストで確認 | fast-check 3,000 件 |
| I4 | 2 度かけても 1 度と同じ（契約内） | テストで確認 | fast-check 3,000 件（探索では 20,000 件で違反 0） |
| I4' | 同上、引用符が閉じない行 | **反例あり** | `can't curl -H "X-API-Key: Q Q" …` は 2 度目に公開部分も消える。漏れではなく過剰マスク。探索で 20,000 件中 1,800 件 |
| I5 | 時間は入力長に線形 | テストで確認 | 6 種の断片の組み合わせを 40k 文字まで繰り返して 25 件、比 < 8（線形 ≈ 4、二次 ≈ 16） |
| I6 | sandbox-lens の例は共有マスカーの出力（空白を詰め 80 字で切る）と一致 | テストで確認 | fast-check 2,000 件。以前は検査されないインラインのコピーだった |
| I7 | 記載した形式の認証情報は残らず、後ろの公開テキストは残る（契約） | テストで確認 | fast-check 5,000 件。同じ 20,000 行で v6 は 23 件漏れ、HEAD は 0 |
| I7' | 引用符が閉じない行での漏れ | **反例あり（軽減）** | 同じ 20,000 行で v6 1,326 件 → HEAD 412 件。HEAD でテストは「0 より大きく v6 より少ない」を固定する |
| I8 | 修正は直前の版より少なく伏せない（既知のキー形の後に任意の文字列） | テストで確認 | fast-check 5,000 件。退行した `(?![\w-])` では `AIza…Q` + `-backup.txt` に縮小して失敗 |

I1a はモデルの証明であって実装の証明ではない。モデルと実装のつながりは I1b の有界網羅だけが支える。
モデルの前提: `mode = 'word'`、JSON 内でも URL 内でもない、外側の引用符なしで始まる。

```sh
bun test ./tests/credential-mask.invariants.test.ts
bun run audit/credential-mask/invariants.ts 6 20000   # 証明、n ≤ 6 の網羅、漏れ件数を invariants.json に
```

## 4. 本変更で直した欠陥（性質が HEAD で見つけたもの）

- M31 URL の userinfo がトークン単独で `*` を含むと丸ごと残った（`***@` を避けるため `*` を一律除外していた）。
- M32 `-` で終わる Google API キー（AIza + 35）が残った（ハイフンの後に単語境界がない）。
  最初の修正 `(?![\w-])` は、v6 が伏せていた「キーの後に `-backup.txt` が続く」形を漏らす退行だった（PR の Codex レビューが指摘）。
  「後ろに語の文字がない、またはキー自身の最後が `-`」に改め、旧版より少なく伏せないことを I8 として検査する。
- M33 迷子の引用符（`can't`、切れたログ行）の後のヘッダ・`-u`・Authorization の値が誤った引用符で読まれ、末尾が残った。
  マッチ自身が開いた引用符（`-H "Key: …"`）を推定より優先する。
- M34 引用符が閉じないテキストで、走査が閉じと誤認した引用符で始まる値が残った。値を引用符なしとしても読み、
  長い方を採る（迷子の引用符はマスクを広げることはあっても狭めない）。
- sandbox-lens: 共有マスカーの検査されないインラインコピーを、検査されるコピー（`hooks/mask.ts`）に置き換えた。

## 5. 限界

- 引用符が閉じない行（契約外）では、まだ 2.1%（20,000 行中 412 行）で漏れる。行全体の引用符の対応が偶然合う場合で、
  語単位の読みでは判別できない。README に「減らすがなくさない」と書いた。
- 2 度がけの非冪等（I4'）は直していない。既存の `***` を信用して広げないようにすると、迷子の引用符の後の本物の
  秘密を残しうるため、漏れない側を優先した。
- 性質の生成器は記載された形式に従う。記載されていない形式の秘密（任意の名前の値）は対象外。
- 呼び出し箇所の性質は `claude plugin test` のモック上で、実際の Claude Code 上での確認ではない。
- 線形性はタイミングに依存する（40k 文字で 30ms 未満なら判定しない）。

## 6. 自己改善（規則にして検査したもの）

- オラクルの誤りを実装の誤りと取り違えない: 網羅検査で出た不一致は、まず最小例で手で読む。今回 3 回はオラクル側の
  誤り（語を値だけで字句解析、空白後の値、スライス長）だった。規則として、変異体（`MUTANTS`）と旧版（v5）で
  検査が失敗すること、HEAD で成立することの両方をテストに入れた。
- 空の成功を通さない: 呼び出し箇所の性質は必ず「`***` に到達した」ことも表明する（zukan の時計なし、旧 stack-dock の
  `tool.register` 未処理を、これで見つけた）。
- 修正は直前の版と比べる: 新しい形を足す修正で、以前伏せていた形を落とさないことを I8 として性質にした（見落としは Codex レビューで判明）。
- 1 つの性質に 2 つの修正を混ぜない: stack-dock は 5d5a52a と 4ef2ec7 を別の性質に分け、各修正の直前で失敗し修正で
  成立することを確かめた。
