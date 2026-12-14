/-
The comparison of DESIGN.md §3.7: `lean --run Compare.lean STATEMENT.ndjson SOLUTION.ndjson`, exit 0 iff
1. every declaration of the statement's export (the closure of `Bounty.Target`) is in the solution's export with an
   identical `ConstantInfo`,
2. `Solution.target` is a theorem with no universe parameters whose type is exactly `.const Bounty.Target []`,
3. every axiom of the solution's export is `propext`, `Classical.choice` or `Quot.sound`,
4. no declaration of the solution's export is unsafe,
5. every declaration of either export whose name is one of Lean's own `Init` is identical to `Init`'s, as the
   toolchain running this program has it. An axiom is allowed by its name (3.), so without this a solution that does
   not import `Init` could declare `axiom propext : Bounty.Target` (or redefine `Eq` or `Iff` under the real axiom),
   and both kernels accept it: an axiom is a declaration like any other to them, and nanoda's `permitted_axioms`
   is also a list of names.
Both exports are read with the toolchain's own reader, which builds a plain map and adds nothing to this process's
environment. The kernels (leanchecker --from-export, nanoda_bin) check the solution's export separately.
With one argument (preflight, §3.4): the statement's export has `Bounty.Target`, a definition of type `Prop` with no
universe parameters, and conditions 3, 4 and 5 hold of it.
-/
import LeanExport.Parse
import Lean.Environment
import Lean.Util.Path
open Lean

def allowed : List Name := [``propext, ``Classical.choice, ``Quot.sound]

def axiomsOk (e : LeanExport.ExportedEnv) : Except String Unit := do
  for n in e.constOrder do
    let some c := e.constMap[n]? | throw s!"missing {n}"
    if c.isUnsafe then throw s!"unsafe declaration: {n}"
    if c matches .axiomInfo _ then
      unless allowed.contains n do throw s!"axiom not allowed: {n}"

/-- Lean's own `Init`, read from the toolchain whose `lean` runs this program (the environment image's), found from
that binary's own place rather than from `PATH` or `LEAN_SYSROOT`. -/
def readInit : IO Environment := do
  initSearchPath (← getBuildDir)
  importModules #[{ module := `Init }] {}

/-- An expression as the export format carries it: without metadata (such as `Nat.add`'s borrow annotations) and
with every `let` marked dependent. The exporter writes neither, and the kernels use neither. -/
partial def noMData (e : Expr) : Expr :=
  e.replace fun
    | .mdata _ b => some (noMData b)
    | .letE n t v b _ => some (.letE n (noMData t) (noMData v) (noMData b) false)
    | _ => none

/-- A declaration with every expression in it without metadata. -/
def noMDataInfo : ConstantInfo → ConstantInfo
  | .axiomInfo v => .axiomInfo { v with type := noMData v.type }
  | .defnInfo v => .defnInfo { v with type := noMData v.type, value := noMData v.value }
  | .thmInfo v => .thmInfo { v with type := noMData v.type, value := noMData v.value }
  | .opaqueInfo v => .opaqueInfo { v with type := noMData v.type, value := noMData v.value }
  | .quotInfo v => .quotInfo { v with type := noMData v.type }
  | .inductInfo v => .inductInfo { v with type := noMData v.type }
  | .ctorInfo v => .ctorInfo { v with type := noMData v.type }
  | .recInfo v => .recInfo { v with type := noMData v.type, rules := v.rules.map fun r => { r with rhs := noMData r.rhs } }

/-- Every declaration of the export that shares its name with one of `Init` is `Init`'s, word for word. -/
def initOk (init : Environment) (e : LeanExport.ExportedEnv) : Except String Unit := do
  for n in e.constOrder do
    if let some c := init.find? n then
      unless some (noMDataInfo c) == (e.constMap[n]?.map noMDataInfo) do
        throw s!"declaration differs from Lean's own: {n}"

def statement (xs : LeanExport.ExportedEnv) : Except String Unit := do
  let some (.defnInfo t) := xs.constMap[`Bounty.Target]? | throw "statement: no definition Bounty.Target"
  unless t.levelParams.isEmpty && t.type == .sort .zero do throw "statement: Bounty.Target is not a Prop"
  axiomsOk xs

def check (init : Environment) (xs sol : LeanExport.ExportedEnv) : Except String Unit := do
  statement xs
  initOk init xs
  -- a declaration that differs is named before one that is missing
  for n in `Bounty.Target :: xs.constOrder.toList do
    if let some c := sol.constMap[n]? then
      unless some c == xs.constMap[n]? do throw s!"declaration differs from the statement's: {n}"
  for n in xs.constOrder do
    unless sol.constMap.contains n do throw s!"declaration of the statement missing: {n}"
  let some (.thmInfo s) := sol.constMap[`Solution.target]? | throw "no theorem Solution.target"
  unless s.levelParams.isEmpty do throw "Solution.target has universe parameters"
  unless s.type == .const `Bounty.Target [] do throw "Solution.target does not have type Bounty.Target"
  axiomsOk sol
  initOk init sol

def read (path : String) : IO LeanExport.ExportedEnv :=
  IO.FS.withFile path .read fun h => LeanExport.parseStream (.ofHandle h)

def main (args : List String) : IO UInt32 := do
  let r ← match args with
    | [x] => do let xs ← read x; let init ← readInit; pure (do statement xs; initOk init xs)
    | [x, s] => do let xs ← read x; let sol ← read s; let init ← readInit; pure (check init xs sol)
    | _ => IO.eprintln "usage: Compare STATEMENT.ndjson [SOLUTION.ndjson]"; return 2
  match r with
  | .ok () => IO.println "compare: accept"; return 0
  | .error e => IO.println s!"compare: reject: {e}"; return 1
