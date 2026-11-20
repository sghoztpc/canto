---
course: Data Preparation and Visualization (DSEB66A)
module: 3
title: Combining Datasets
time: 1.5 h
sources: [L2 s14-20, N2, N4 Parts C and I, P2 §5 A2 §9 E1 §13, PDSH ch18-19, PDA §8.2]
tested_on: [pandas 2.3.3, pandas 3.0.6]
tags: [dpv, course, module, pandas, merge]
---

# M03: Combining Datasets

← [[M02 - Loading and Diagnosing Data|M02]] | [[00 - Course Map]] | Next → [[M04 - Aggregation and Reshaping|M04]]

> [!abstract] Module at a glance
> **Lessons:** 3.1 Stacking with `concat` · 3.2 Database-style `merge` and join types · 3.3 Validating a merge (with the US-states case study)
> **Sources:** Lesson 2 slides 14–20 [L2], lecture notebook 2 [N2], Project 1 Parts C and I [N4], Project 2 brief [P2], *PDSH* ch18–19, *PDA* §8.2.
> **Threshold concept:** *index alignment* (from [[M01 - Pandas Foundations|M01]]) **scaled up**. `concat` aligns on the axis you are *not* stacking along; `merge` aligns rows by **key values**. Both silently create NaN, or silently multiply rows, when keys don't match the way you assumed.

```python
import numpy as np
import pandas as pd
```

---

## Lesson 3.1: Stacking with `concat`

### 1. Learning objectives
- Stack DataFrames vertically (`axis=0`) or side by side (`axis=1`) with `pd.concat`.
- Control the result with `join`, `ignore_index`, `keys` and `verify_integrity`.
- Harmonize column names and add a source variable *before* stacking.

### 2. Why this matters
Real data arrives in pieces: one file per year [N4 Part C; P2 §5], one sheet per branch, one export per month. Stacking them is the first step of every multi-period analysis. Project 2's year-on-year comparison starts with `concat` of the 2018 and 2019 files [P2 §13].

### 3. Core explanation

**Signature [L2 s14; PDSH ch18; PDA Table 8-3]:**
```text
pd.concat(objs, axis=0, join='outer', ignore_index=False, keys=None, names=None, verify_integrity=False)
```

| Argument | Meaning |
|---|---|
| `objs` | a list (or dict) of Series/DataFrames, e.g. `[df1, df2]` |
| `axis` | `0`/`'index'` stacks **rows** (default); `1`/`'columns'` places side by side |
| `join` | what to do with the **other** axis: `'outer'` = union (default, gaps become NaN), `'inner'` = intersection (drop non-shared) |
| `ignore_index` | discard the old index and number rows 0..n−1 |
| `keys` | label each piece, creating a MultiIndex (`x`, `y`) [L2 s15] |
| `verify_integrity` | raise an error if the result has duplicate index labels |

**How it aligns.** Stacking rows (`axis=0`) lines up **columns by name**. Columns that exist in only one piece are kept with NaN elsewhere (`outer`) or dropped (`inner`) [L2 s14]. Stacking columns (`axis=1`) lines up **rows by index label**. This is M01's alignment rule again.

**The index is preserved, even if it repeats [PDSH ch18].** Two files read from disk both start at 0, so the stacked result has labels 0, 1, … twice. Then `.loc[0]` returns *two* rows. Fix with `ignore_index=True` [L2 s15; N4 Task C2], or detect with `verify_integrity=True`.

**`append` is gone.** [L2 s16] and PDSH ch18 show `df1.append(df2)`.

> [!warning] ⚠ Source problem [L2 s16; PDSH ch18]
> 1. `DataFrame.append` was **removed in pandas 2.0** (`AttributeError`, verified on 2.3.3 and 3.0.6). Use `pd.concat([df1, df2])`.
> 2. The slide equates `df1.append(df2)` with `pd.concat([df1, df2], ignore_index=True)`. That's wrong: `append` *kept* the index, so its true equivalent is `pd.concat([df1, df2])`. The slide's example only looks equivalent because df1's labels (1, 2) and df2's (3, 4) happen not to overlap.
> 3. The slide's signature also lists `join_axes=None` [L2 s14], removed in pandas 1.0. To force the other axis, use `.reindex(columns=...)` after concatenating.

**Efficiency [PDSH ch18].** Each concatenation copies data. If you have many pieces (e.g. 12 monthly files), collect them in a **list** and call `pd.concat` once. Don't concatenate inside a loop.

**Harmonize first [P2 §5 A2].** Before stacking two years: make the column names identical (`rename`), keep only the shared analysis variables, and **add a `Year` column** to each piece so you still know where each row came from.

### 4. Worked examples

**Example 1 (source) [L2 s14 practice]: outer vs inner, and the index.**

```python
df1 = pd.DataFrame([["a", 1], ["b", 2]], columns=["letter", "number"])
df2 = pd.DataFrame([["c", 3, "cat"], ["d", 4, "dog"]], columns=["letter", "number", "animal"])

print(pd.concat([df1, df2]))                       # outer: 'animal' kept, NaN for a, b; index 0,1,0,1
print(pd.concat([df1, df2], join="inner"))         # inner: only shared columns letter, number
print(pd.concat([df1, df2], ignore_index=True))    # index renumbered 0..3
```

```
  letter  number animal          letter  number          letter  number animal
0      a       1    NaN       0      a       1       0      a       1    NaN
1      b       2    NaN       1      b       2       1      b       2    NaN
0      c       3    cat       0      c       3       2      c       3    cat
1      d       4    dog       1      d       4       3      d       4    dog
```

Step by step:
1. Columns were matched by **name**: `letter` and `number` exist in both; `animal` only in df2.
2. With `outer`, `animal` survives and rows a, b get NaN. With `inner`, `animal` is dropped.
3. The index repeats (0, 1, 0, 1) until `ignore_index=True` renumbers it.

**Example 2 (source) [L2 s15]: keys and integrity.**

```python
x = pd.DataFrame({"A": ["A0", "A1"], "B": ["B0", "B1"]})
y = pd.DataFrame({"A": ["A2", "A3"], "B": ["B2", "B3"]})
print(pd.concat([x, y], keys=["x", "y"]))         # MultiIndex: (x,0), (x,1), (y,0), (y,1)

try:
    pd.concat([x, y], verify_integrity=True)
except ValueError as e:
    print("ValueError:", e)                       # Indexes have overlapping values: [0, 1]
```

`keys` is the "keep a source label" option. `pd.concat([df18, df19], keys=[2018, 2019], names=["Year", None])` gives you a `Year` index level without adding a column by hand. The MultiIndex is explained in [[M04 - Aggregation and Reshaping|M04]].

**Example 3 (source task, stand-in data) [N4 Tasks C1–C2; P2 §5 A2]: two periods into one table.** Project 1's two files are not in the course repository, so we split the lecturer's OnlineRetail into a Jan–Mar and an Apr–Jun file and reset their indexes, which is exactly what two separately loaded CSVs look like [Added context: stand-in data].

```python
retail = pd.read_csv("https://raw.githubusercontent.com/ntlong-NEU/DSEB65A-DataPre-Visual/"
                     "refs/heads/main/Data/OnlineRetail.csv")
retail["InvoiceDate"] = pd.to_datetime(retail["InvoiceDate"], format="%Y-%m-%d %H:%M:%S")
q1 = retail[retail["InvoiceDate"] < "2011-04-01"].reset_index(drop=True)    # like file 1
q2 = retail[retail["InvoiceDate"] >= "2011-04-01"].reset_index(drop=True)   # like file 2
print(len(q1), len(q2))                                     # 99602 103820

stacked = pd.concat([q1.assign(Period="Q1"), q2.assign(Period="Q2")])
print(len(stacked), stacked.index.is_unique)                # 203422 False  <- labels 0.. appear twice
stacked = pd.concat([q1.assign(Period="Q1"), q2.assign(Period="Q2")], ignore_index=True)
print(stacked.index.is_unique, stacked["Period"].value_counts().to_dict())  # True {'Q2': 103820, 'Q1': 99602}

# Task C1: transaction lines by country, compared across periods (M01 alignment)
c1, c2 = q1["Country"].value_counts(), q2["Country"].value_counts()
only_one = (c2 - c1)[(c2 - c1).isna()].index.tolist()
print(only_one)   # ['Brazil', 'European Community', 'Lebanon', 'Malta', 'Saudi Arabia', 'USA', ...]
```

Interpretation: the stacked table has 99,602 + 103,820 = 203,422 rows, a check you should always do. Eight countries appear in only one quarter, so plain subtraction gives NaN for them. `c2.sub(c1, fill_value=0)` treats "absent" as "zero lines", which is right for transaction counts (no orders really means zero). `.assign(Period=...)` adds the source label before stacking [P2 §5 A2].

### 5. Visual aid

```
axis=0 (stack rows)                    axis=1 (side by side)
┌────────────┐                         ┌──────┐┌──────┐
│ df1        │  columns matched        │ df1  ││ df2  │  rows matched
├────────────┤  by NAME                │      ││      │  by INDEX label
│ df2        │                         └──────┘└──────┘
└────────────┘
join='outer' → union of the other axis (NaN-filled); join='inner' → intersection
```

### 6. Common misconceptions and pitfalls
- *"concat renumbers rows."* It doesn't, unless `ignore_index=True`. Repeated labels break `.loc`.
- *"concat matches columns by position."* By **name**. A column called `Customer ID` in one year and `CustomerID` in the other gives **two** half-empty columns. Harmonize names first [P2 §5 A2].
- *"`df.append` still works."* Removed in pandas 2.0.
- *"Concatenating in a loop is fine."* Each call copies everything, so build a list and concat once [PDSH ch18].

### 7. Check your understanding
1. Two monthly files both have columns `[order_id, amount]`, but March also has `voucher`. What does `pd.concat([feb, mar])` contain, and what changes with `join='inner'`?
2. Why is `ignore_index=True` useful after reading two CSVs?
3. What is the modern replacement for `df1.append(df2)`, exactly?

### 8. Key takeaways
- `pd.concat([...])` stacks rows (`axis=0`) or columns (`axis=1`); the other axis is aligned by label [L2 s14].
- `join='outer'` keeps everything (NaN gaps); `'inner'` keeps the shared part [L2 s14].
- `ignore_index=True` renumbers; `keys=` records the source; `verify_integrity=True` checks for duplicates [L2 s15; PDSH ch18].
- Harmonize names and add a source column before stacking [P2 §5 A2].

### 9. Sources
[L2 s14–s16]; [N4 Tasks C1–C2]; [P2 §5 A2, §13]; [PDSH ch18]; [PDA §8.2, Table 8-3]. Stand-in split of OnlineRetail and the `append` equivalence correction: [Added context], verified by running.

---

## Lesson 3.2: Database-style `merge` and join types

### 1. Learning objectives
- Join two tables on key columns with `pd.merge`, choosing `on` / `left_on`+`right_on` / `left_index`+`right_index`.
- Predict the rows produced by `inner`, `left`, `right` and `outer` joins.
- Recognise one-to-one, many-to-one and many-to-many relationships and predict their row counts.

### 2. Why this matters
Concatenation adds more of the *same kind* of record. Merging adds *new information about* each record: product descriptions to transactions [N4 Part I], industry names to enterprises via the VSIC lookup [P2 §9 E1], full state names and areas to population counts [L2 s20]. It's the operation behind the M00 "slow-shipping complainers" question.

### 3. Core explanation

**What `merge` does [L2 s18; PDSH ch19].** `pd.merge(left, right, ...)` implements SQL-style joins. For every pair of rows whose **key values are equal**, it outputs one combined row. The keys come from:
- `on='col'`: a column with the same name in both tables (if omitted, pandas uses **all** shared column names; PDA advises naming the key explicitly);
- `left_on='a', right_on='b'`: different names (you'll get both columns; drop one);
- `left_index=True` / `right_index=True`: use the index as the key. `df.join(other)` is shorthand for an index-based **left** join [PDSH ch19; PDA §8.2].

`merge` normally **discards the index** (except in index-based merges) [PDSH ch19].

**`how`: which unmatched keys survive [L2 s18; PDA Table 8-1].**

| `how=` | keeps keys found in… | unmatched side filled with |
|---|---|---|
| `'inner'` (default) | **both** tables (intersection) | n/a (unmatched rows dropped) |
| `'left'` | the left table | NaN in right's columns |
| `'right'` | the right table | NaN in left's columns |
| `'outer'` | **either** table (union) | NaN on the missing side |

The slide's Venn diagram also shows "left join (if NULL)": rows in the left with **no** match, called an **anti-join**. pandas has no `how=` for it; use `indicator=True` and keep `_merge == 'left_only'` [PDA Table 8-2; Added context naming].

**Relationship types [L2 s18–19; PDSH ch19].** The type depends on how often each key value appears on each side:
- **one-to-one**: each key appears at most once on both sides; output ≤ max(rows).
- **many-to-one**: duplicates on one side only (e.g. many transactions per product); output = left rows (for a left join, if every key matches at most one right row).
- **many-to-many**: duplicates on both sides. Every left row with key $k$ pairs with every right row with key $k$, a **Cartesian product** within each key [PDA §8.2]:
$$\text{rows}(k) = n_L(k) \times n_R(k), \qquad \text{rows}_{\text{inner}} = \sum_{k \in K_L \cap K_R} n_L(k)\,n_R(k).$$

**Overlapping column names** that aren't keys get suffixes `_x`, `_y`. Set meaningful ones, e.g. `suffixes=('_2018', '_2019')` [PDSH ch19; PDA Table 8-2].

### 4. Worked examples

**Example 1 (source) [L2 s18–19; PDSH ch19]: the three relationship types.**

```python
df1 = pd.DataFrame({"employee": ["Bob", "Jake", "Lisa", "Sue"],
                    "group": ["Accounting", "Engineering", "Engineering", "HR"]})
df2 = pd.DataFrame({"employee": ["Lisa", "Bob", "Jake", "Sue"],
                    "hire_date": [2004, 2008, 2012, 2014]})
df3 = pd.merge(df1, df2)                    # one-to-one on the shared column 'employee'
print(df3)

df4 = pd.DataFrame({"group": ["Accounting", "Engineering", "HR"],
                    "supervisor": ["Carly", "Guido", "Steve"]})
print(pd.merge(df3, df4))                   # many-to-one: Engineering's supervisor repeats

df5 = pd.DataFrame({"group": ["Accounting", "Accounting", "Engineering", "Engineering", "HR", "HR"],
                    "skills": ["math", "spreadsheets", "coding", "linux", "spreadsheets", "organization"]})
mm = pd.merge(df1, df5)                     # many-to-many on 'group'
print(len(mm))                              # 8
```

Row count for the many-to-many, using the formula: Accounting 1×2 + Engineering 2×2 + HR 1×2 = 2 + 4 + 2 = **8** ✓.
Note in the one-to-one case that `df2` lists employees in a different order (Lisa first). `merge` matches by **value**, not position, so Bob still gets 2008.

**Example 2 (source) [PDSH ch19]: the four `how` options on one pair.**

```python
food = pd.DataFrame({"name": ["Peter", "Paul", "Mary"], "food": ["fish", "beans", "bread"]})
drink = pd.DataFrame({"name": ["Mary", "Joseph"], "drink": ["wine", "beer"]})
for how in ["inner", "left", "right", "outer"]:
    print(how, pd.merge(food, drink, on="name", how=how)["name"].tolist())
# inner ['Mary'] | left ['Peter', 'Paul', 'Mary'] | right ['Mary', 'Joseph'] | outer ['Joseph', 'Mary', 'Paul', 'Peter']

anti = pd.merge(food, drink, on="name", how="left", indicator=True)
print(anti.loc[anti["_merge"] == "left_only", "name"].tolist())   # ['Peter', 'Paul']: ate but didn't drink
```

**Example 3 (source pattern) [N2; L2 s18 `left_on`/`right_on`].** The US-states files name the key differently: `state/region` in the population table, `abbreviation` in the lookup:

```python
pop = pd.read_csv("https://raw.githubusercontent.com/jakevdp/data-USstates/master/state-population.csv")
abbrevs = pd.read_csv("https://raw.githubusercontent.com/jakevdp/data-USstates/master/state-abbrevs.csv")
df01 = pd.merge(pop, abbrevs, left_on="state/region", right_on="abbreviation", how="inner")
print(pop.shape, df01.shape)        # (2544, 4) (2448, 6)  <- 96 rows disappeared!
```

Both key columns are kept (`state/region` and `abbreviation`). And an inner join quietly dropped 96 rows. Lesson 3.3 finds out why.

### 5. Visual aid

```
LEFT                RIGHT              inner  left   right  outer
key  a              key  b             ─────  ─────  ─────  ─────
 k1  ·               k1  ·              k1     k1     k1     k1
 k2  ·               k3  ·                     k2            k2
                                                      k3     k3
```

| Relationship | Duplicated keys in… | Output rows (inner) |
|---|---|---|
| one-to-one | neither | ≤ min side |
| many-to-one | one side | = rows of the "many" side that match |
| many-to-many | both | $\sum_k n_L(k)\,n_R(k)$, can explode |

### 6. Common misconceptions and pitfalls
- *"merge keeps my index."* It usually resets it. Use `left_index`/`right_index` or `join` if the index is the key.
- *"Not specifying `on` is fine."* pandas joins on **every** shared column name. If both tables happen to have a `date` or `name` column, it becomes part of the key silently [PDA §8.2]. [N2]'s `pd.merge(df01, areas)` works only because `state` is the sole shared column.
- *"A left join never changes the number of left rows."* It **adds** rows when a key matches several right rows (many-to-many). See Lesson 3.3.
- *"inner is the safe default."* It silently drops non-matching rows. Use `outer` with `indicator=True` first to *see* what doesn't match.

### 7. Check your understanding
4. Left keys `[a, a, b, c, d]`, right keys `[a, a, b, e]`. How many rows for inner, left, right, outer?
5. When should you use `left_on`/`right_on` instead of `on`?
6. How do you find customers in a customer list who never placed an order?

### 8. Key takeaways
- `merge` joins on key **values**; `how` decides which unmatched keys survive [L2 s18].
- one-to-one / many-to-one / many-to-many depend on key duplication; many-to-many multiplies rows [L2 s19; PDSH ch19].
- Name keys explicitly (`on=`, `left_on`/`right_on`) and set meaningful `suffixes` [PDA §8.2].
- Anti-join = `indicator=True` + `_merge == 'left_only'`.

### 9. Sources
[L2 s18–s20]; [N2]; [PDSH ch19]; [PDA §8.2, Tables 8-1, 8-2]. The row-count formula, the anti-join name and the warning about implicit keys in [N2]: [Added context], verified by running.

---

## Module summary
`concat` stacks pieces of the **same** kind of record and aligns the other axis by label: harmonize names, add a source column, `ignore_index=True`, and build a list rather than appending in a loop (3.1). `merge` adds **new** information by matching key values. `how` decides which unmatched keys survive, and key duplication decides the relationship, with many-to-many producing a Cartesian product per key (3.2). Because merges fail silently, every merge gets a checklist: unique lookup keys, matching formats, `validate=`, `indicator=True`, row counts before and after, and a reported match rate (3.3). On the course's own data this checklist exposed a dropped territory (Puerto Rico) and 24,128 phantom transaction rows.

## Practice problems

**P3.1 (recall).** Choose `how` for each: (a) add product descriptions to every transaction; (b) list only employees who have a recorded supervisor; (c) build a complete list of all customers seen in either the 2018 or 2019 file; (d) attach 2019 revenue to the 2018 firm list, keeping only 2018 firms.

**P3.2 (calculation).** Left keys `[a, a, b, c, d]`, right keys `[a, a, b, e]` (each with one value column). Compute the row counts for inner, left, right and outer joins, showing the formula.

**P3.3 (application: concat).** January's export has columns `[Ma_HD, Ngay, Tien]`; February's has `[ma_hd, ngay, tien, voucher]`. Write code that produces one table with columns `[ma_hd, ngay, tien, voucher, Month]`, a clean 0..n−1 index, and NaN vouchers for January.

**P3.4 (debugging).** Explain why this merge returns zero matches, and fix it:
```python
# ⚠ contains intentional bugs: this block runs but finds no matches
orders = pd.DataFrame({"CustomerID": [13313.0, 17850.0], "amount": [120, 80]})
customers = pd.DataFrame({"CustomerID": ["13313", "17850 "], "segment": ["VIP", "New"]})
orders["CustomerID"] = orders["CustomerID"].astype(str)
print(pd.merge(orders, customers, on="CustomerID"))      # empty!
```

**P3.5 (analysis: real data).** In Lesson 3.3 Example 2, the naive left merge produced 227,550 rows. (a) What would `retail_final.Quantity.sum()` be off by, conceptually? (b) Why is `keep='first'` a weak rule for choosing a description? (c) Propose a better rule.

**P3.6 (application: anti-join).** Given `customers` (id, name) and `orders` (order_id, id), write code to list customers who never ordered, and report how many.

**P3.7 (analysis: case study).** In the US-states case, explain *why* N2's inner join gives no error, and write two sentences for a manager on why the corrected ranking differs.

**P3.8 (open-ended: Project 2).** You have harmonized 2018 and 2019 enterprise files, both with `Masothue` and `TongDoanhThu`. (a) Write the code to match firms observed in both years and compute `RevenueGrowthPct` (respecting rule 6 from M02). (b) Which join type gives "continuing firms"? (c) Explain **survivorship bias** in this context [P2 §13] and one way to report it honestly.

## Full solutions

> [!success]- P3.1 solution
> (a) **left** (transactions are the "many" side; keep all, even without a description) [N4 I2]. (b) **inner** (only employees with a match). (c) **outer** (union of both years) with `indicator=True` to see who appears in only one year. (d) **left** with the 2018 list on the left.

> [!success]- P3.2 solution
> Counts: $n_L$: a 2, b 1, c 1, d 1. $n_R$: a 2, b 1, e 1.
> - **inner** = $\sum_{k\in\{a,b\}} n_L n_R = 2\cdot2 + 1\cdot1 = 5$
> - **left** = inner + unmatched left (c, d) = 5 + 2 = **7**
> - **right** = inner + unmatched right (e) = 5 + 1 = **6**
> - **outer** = inner + c + d + e = **8**
> ```python
> L = pd.DataFrame({"k": list("aabcd"), "x": range(5)})
> R = pd.DataFrame({"k": list("aabe"), "y": range(4)})
> print({h: len(pd.merge(L, R, on="k", how=h)) for h in ["inner", "left", "right", "outer"]})
> # {'inner': 5, 'left': 7, 'right': 6, 'outer': 8}
> ```

> [!success]- P3.3 solution
> ```python
> jan = pd.DataFrame({"Ma_HD": ["HD01", "HD02"], "Ngay": ["2024-01-03", "2024-01-09"], "Tien": [150, 90]})
> feb = pd.DataFrame({"ma_hd": ["HD03"], "ngay": ["2024-02-02"], "tien": [200], "voucher": ["TET24"]})
> jan = jan.rename(columns=str.lower)                  # harmonize names FIRST
> both = pd.concat([jan.assign(Month=1), feb.assign(Month=2)], ignore_index=True)
> print(both)
> #   ma_hd        ngay  tien  Month voucher
> # 0  HD01  2024-01-03   150      1     NaN
> # 1  HD02  2024-01-09    90      1     NaN
> # 2  HD03  2024-02-02   200      2   TET24
> both = both[["ma_hd", "ngay", "tien", "voucher", "Month"]]   # requested column order
> ```
> Without the `rename`, you'd get six half-empty columns (`Ma_HD` and `ma_hd`, …), because concat matches by **name**.

> [!success]- P3.4 solution
> Two format mismatches: (1) the float IDs became `'13313.0'` (M02's trailing `.0` problem); (2) `'17850 '` has a trailing space. No key value is equal, so there are no matches and no error.
> ```python
> orders = pd.DataFrame({"CustomerID": [13313.0, 17850.0], "amount": [120, 80]})
> customers = pd.DataFrame({"CustomerID": ["13313", "17850 "], "segment": ["VIP", "New"]})
> orders["CustomerID"] = orders["CustomerID"].astype(int).astype(str)
> customers["CustomerID"] = customers["CustomerID"].str.strip()
> print(pd.merge(orders, customers, on="CustomerID", validate="one_to_one"))   # 2 rows
> ```

> [!success]- P3.5 solution
> (a) Every transaction line for a code with $d$ descriptions is counted $d$ times, so `Quantity.sum()` is inflated by $\sum (d-1)\times$ (quantity of those lines). It's not a fixed offset; it's whatever those lines sum to. Revenue would be inflated the same way.
> (b) `first` depends on **file order**: for `15058A` it could pick the damage note `wet/rusty` instead of the product name.
> (c) Use the **most frequent** description per code (the mode across all transactions), which picks `BLUE POLKADOT GARDEN PARASOL` and `WRAP CAROUSEL`. That needs `groupby` (M04). Additionally, flag codes whose descriptions look like damage notes (`wet`, `damaged`) for review (M05 string tools).

> [!success]- P3.6 solution
> ```python
> customers = pd.DataFrame({"id": [1, 2, 3, 4], "name": ["An", "Binh", "Chi", "Dung"]})
> orders = pd.DataFrame({"order_id": [10, 11, 12], "id": [1, 1, 3]})
> m = pd.merge(customers, orders, on="id", how="left", indicator=True)
> never = m.loc[m["_merge"] == "left_only", ["id", "name"]]
> print(never, len(never))      # Binh, Dung -> 2
> ```
> Alternative without a merge: `customers[~customers['id'].isin(orders['id'])]` (M01's `isin`).

> [!success]- P3.7 solution
> An inner join is *defined* to drop non-matching keys, so pandas did exactly what it was asked. Missing PR/USA rows aren't an error from its point of view. The check (outer + indicator, or row counts: 2,544 → 2,448) is your job.
> *Manager version:* "The first ranking left out Puerto Rico because it was missing from a lookup table, not because of its data. Once that was fixed, Puerto Rico ranks second-densest (≈1,059 people per square mile), ahead of New Jersey; the national total was excluded because it isn't a state or territory."

> [!success]- P3.8 model answer
> ```python
> y18 = pd.DataFrame({"Masothue": ["0101", "0102", "0103", "0105"], "TongDoanhThu": [100.0, 0.0, 250.0, 80.0]})
> y19 = pd.DataFrame({"Masothue": ["0101", "0102", "0103", "0104"], "TongDoanhThu": [120.0, 30.0, 200.0, 60.0]})
> panel = pd.merge(y18, y19, on="Masothue", how="inner", suffixes=("_2018", "_2019"), validate="one_to_one")
> base_ok = panel["TongDoanhThu_2018"] > 0
> panel["RevenueGrowthPct"] = np.where(base_ok,
>     100 * (panel["TongDoanhThu_2019"] - panel["TongDoanhThu_2018"]) / panel["TongDoanhThu_2018"], np.nan)
> print(panel)                      # 0101 +20%, 0102 NaN (zero base), 0103 -20%
> who = pd.merge(y18[["Masothue"]], y19[["Masothue"]], how="outer", indicator=True)
> print(who["_merge"].value_counts().to_dict())   # both 3, left_only 1 (exited), right_only 1 (entered)
> ```
> (b) **inner** on `Masothue` (with `validate='one_to_one'` after deduplication in M02) gives continuing firms.
> (c) **Survivorship bias:** firms that exited before 2019 (here `0105`) are excluded. Exits are often firms that were doing badly, so the median growth of *continuing* firms overstates how the whole 2018 population fared. Honest reporting: state how many 2018 firms are matched (3 of 4 = 75%), how many exited and entered (the outer-join counts), and describe results as "growth among continuing firms" [P2 §13].

## Answer key: Check your understanding

> [!success]- Answers 1–9
> 1. All three columns. `voucher` is NaN for February rows, and the index repeats unless `ignore_index=True`. With `join='inner'`, only `order_id` and `amount` remain [L2 s14].
> 2. Each CSV has its own 0..n−1 index, so the stack would repeat labels, and `.loc` would return several rows per label [PDSH ch18].
> 3. `pd.concat([df1, df2])` (index kept, like `append` did). Add `ignore_index=True` only if you want renumbering.
> 4. inner 5, left 7, right 6, outer 8 (see P3.2).
> 5. When the key column has different names in the two tables (e.g. `state/region` vs `abbreviation`) [L2 s18; N2].
> 6. Anti-join: `merge(customers, orders, how='left', indicator=True)` and keep `_merge == 'left_only'`; or `~customers.id.isin(orders.id)`.
> 7. 450 left rows matched **several** right rows: the "lookup" side has duplicate keys (many-to-many). `validate='many_to_one'` would have raised `MergeError`.
> 8. `both` = key found in both tables; `left_only` = only in the left table; `right_only` = only in the right table.
> 9. A forced match invents an industry for a firm. Industry statistics would then contain firms that don't belong there, and the data problem would be hidden instead of reported [P2 §2].

## Glossary

| Term (Vietnamese) | Meaning | Source |
|---|---|---|
| Concatenation (nối/ghép bảng) | stacking pandas objects along an axis | [L2 s14] |
| `join='outer'/'inner'` (concat) | union / intersection of the other axis | [L2 s14] |
| `ignore_index` | renumber the concatenation axis 0..n−1 | [L2 s15] |
| `keys` | label each concatenated piece, creating a MultiIndex | [L2 s15] |
| `verify_integrity` | raise if the result's index has duplicates | [PDSH ch18] |
| Harmonization | making column names/definitions consistent across sources | [P2 §5 A2] |
| Merge / join (kết nối bảng) | combine tables by matching key values | [L2 s18] |
| Key (khóa) | column(s) whose values identify matching records | [L2 s18] |
| inner / left / right / outer join | keep keys in both / left / right / either table | [L2 s18; PDA Table 8-1] |
| Anti-join | left rows with no match in the right table | [L2 s18 Venn; Added context name] |
| One-to-one / many-to-one / many-to-many | key-duplication patterns determining output size | [L2 s18–19] |
| Cartesian product | all pairs of matching rows when both sides repeat a key | [PDA §8.2] |
| `suffixes` | labels added to overlapping non-key columns | [PDSH ch19] |
| `validate` | assert the expected relationship; raises `MergeError` | [PDA Table 8-2] |
| `indicator` / `_merge` | column showing whether each row matched | [PDA Table 8-2] |
| Lookup / master table | one-row-per-key reference table (products, VSIC) | [N4 Part I; P2 §2] |
| Match rate | share of records that found a key in the lookup | [P2 §9 E1] |
| Survivorship bias | distortion from analysing only units that "survived" to be observed again | [P2 §13] |
