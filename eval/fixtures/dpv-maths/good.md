---
course: Data Preparation and Visualization (DSEB66A)
module: 10
title: Dimensionality Reduction
time: 3 h
sources: [L9 s1-65, F s11, DPML Part VII, PDSH ch45-46]
tested_on: [pandas 2.3.3, pandas 3.0.6, scikit-learn 1.9.1]
tags: [dpv, course, module, ml-prep, pca, svd, tsne]
---

# M10: Dimensionality Reduction

← [[M09 - Feature Selection|M09]] | [[00 - Course Map]] | Next → [[M11 - Leakage-Free Pipelines|M11]]

> [!abstract] Module at a glance
> **Lessons:** 10.1 The curse of dimensionality and PCA by hand · 10.2 Explained variance, scree plots and the scaling prerequisite · 10.3 SVD and its variants: Truncated, Incremental, Kernel PCA · 10.4 Manifold learning: t-SNE (and UMAP) · 10.5 Reconstruction, PCA in pipelines, and the leakage question
> **Sources:** Lesson 9 slides [L9], Foundations deck [F s11], Brownlee *DPML* Part VII, *PDSH* ch45–46.
> **Selection vs reduction [L9 s2, s61]:** M09 kept a *subset* of the original columns (interpretable). Reduction builds *new* coordinates $z = f(x) \in \mathbb R^K$, $K \ll P$, that keep as much information as possible but mix all the originals.

> [!tip] Linear-algebra recap (for 10.1)
> For a square matrix $S$, an **eigenvector** $v$ satisfies $Sv = \lambda v$: $S$ only stretches $v$, by the **eigenvalue** λ. For a symmetric $S$ (like a covariance matrix) the eigenvalues are real, and the eigenvectors of distinct eigenvalues are perpendicular. For a 2×2 matrix the eigenvalues solve $\lambda^2 - \operatorname{tr}(S)\lambda + \det(S) = 0$.

```python
import math
import numpy as np
import pandas as pd
from sklearn.decomposition import PCA, TruncatedSVD, IncrementalPCA, KernelPCA
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.datasets import load_wine, make_circles, load_digits, load_breast_cancer
from sklearn.model_selection import train_test_split, cross_val_score, GridSearchCV
from sklearn.pipeline import Pipeline
from sklearn.manifold import TSNE
from sklearn.feature_extraction.text import TfidfVectorizer
```

---

## Lesson 10.1: The curse of dimensionality and PCA by hand

### 1. Learning objectives
- Explain the curse of dimensionality (empty corners, distance concentration).
- Derive PCA as maximising projected variance, i.e. as an eigenvalue problem of the covariance matrix.
- Compute PCA for a 2-D dataset by hand: centring, covariance, eigenvalues, eigenvectors, scores.

### 2. Why this matters
With many features, distance-based methods (KNN, SVM, k-means, LOF from M07) lose their power, and collinear features destabilise linear models. PCA compresses correlated features into a few uncorrelated components, and it underlies SVD, LSA and many pipelines [L9 s5, s18].

### 3. Core explanation

**The curse of dimensionality [L9 s5].**
- *Volume concentrates in corners.* The ball inscribed in the cube $[-1, 1]^P$ has volume $V_P = \pi^{P/2}/\Gamma(P/2 + 1)$, while the cube's is $2^P$. Their ratio falls from 0.785 (P = 2) to 0.0025 (P = 10) to about 0 (P = 20) (verified below), so almost all the volume sits in the corners and data becomes sparse.
- *Distances concentrate.* For i.i.d. features, $\dfrac{d_{\max} - d_{\min}}{d_{\min}} \to 0$ as $P \to \infty$: the nearest and farthest neighbours become almost equally far, and "nearest" stops meaning much.

PCA's goal: a low-dimensional subspace ($K \ll P$) that keeps most of the variance [L9 s5].

**PCA as an optimisation [L9 s6–s8].** Centre the data ($X_c = X - \bar x$) and form the sample covariance $S = \frac{1}{N-1}X_c^\top X_c$ (diagonal = variances; off-diagonal = covariances; symmetric and positive semi-definite, so eigenvalues are real and ≥ 0 [L9 s7]). Find the unit direction $v_1$ that maximises the variance of the projections $z_i = x_{c,i}^\top v_1$:
$$\max_{\lVert v_1\rVert = 1} v_1^\top S v_1 .$$
With a Lagrange multiplier, $\mathcal L = v_1^\top S v_1 - \lambda_1(v_1^\top v_1 - 1)$, and $\nabla = 0$ gives
$$S v_1 = \lambda_1 v_1,\qquad \operatorname{Var}(z_1) = v_1^\top S v_1 = \lambda_1 .$$
So **PC1 is the top eigenvector, and its variance is the top eigenvalue** [L9 s8]. Later components are the next eigenvectors, perpendicular to the earlier ones, and the component scores are **uncorrelated** [L9 s13]. Total variance is preserved: $\operatorname{tr}(S) = \sum_j s_{jj} = \sum_j \lambda_j$ [L9 s8].

**Same thing, other view [L9 s6].** By Pythagoras, $\lVert x_{c,i}\rVert^2 = z_{i1}^2 + \lVert e_i\rVert^2$ (projection² + residual²). The left side is fixed, so **maximising projected variance = minimising reconstruction error**.

**Centring is mandatory [L9 s9]**: otherwise PC1 points at the data's offset from the origin, not along its spread.

### 4. Worked examples

**Example 1 (source) [L9 s9–s12]: PCA of four points by hand.** $X$: (1, 2), (3, 4), (5, 5), (7, 9).

*Step 1: centre.* Means are (4, 5), so $X_c$ = (−3, −3), (−1, −1), (1, 0), (3, 4).

*Step 2: covariance* ($N - 1 = 3$):
- $s_{11} = (9+1+1+9)/3 = 6.667$;
- $s_{22} = (9+1+0+16)/3 = 8.667$;
- $s_{12} = (9+1+0+12)/3 = 7.333$.

*Step 3: eigenvalues.* $\operatorname{tr} = 15.333$, $\det = 6.667 \cdot 8.667 - 7.333^2 = 57.78 - 53.78 = 4.0$. Solving $\lambda^2 - 15.333\lambda + 4 = 0$ gives $\lambda = (15.333 \pm \sqrt{235.1 - 16})/2$, so **λ₁ = 15.068, λ₂ = 0.265**.

*Step 4: eigenvector.* $(6.667 - 15.068)v_{11} + 7.333v_{12} = 0$ gives $v_{12} = 1.146v_{11}$; normalised, $v_1 = (0.657, 0.754)$.

*Step 5: scores* $z_1 = x_c^\top v_1$: (−3, −3) → −4.233; (−1, −1) → −1.411; (1, 0) → 0.657; (3, 4) → 4.987.

*Step 6: information kept* = 15.068/15.333 = **98.3%** on one axis.

```python
X = np.array([[1, 2], [3, 4], [5, 5], [7, 9]], dtype=float)
Xc = X - X.mean(axis=0)
S = Xc.T @ Xc / (len(X) - 1)
print(S.round(3), round(np.trace(S), 3), round(np.linalg.det(S), 3))   # [[6.667 7.333] [7.333 8.667]] 15.333 4.0
pca = PCA().fit(X)
print(pca.explained_variance_.round(3), pca.explained_variance_ratio_.round(4))   # [15.068 0.265] [0.9827 0.0173]
print(pca.components_.round(3))              # [[0.658 0.753] [0.753 -0.658]]: rows are v1, v2
print(pca.transform(X)[:, 0].round(3))       # [-4.233 -1.411 0.658 4.986]
print(np.cov(pca.transform(X).T).round(6))   # diagonal: the scores are uncorrelated
```

(Eigenvectors are defined up to sign: scikit-learn may return $-v$. Signs carry no meaning.)

**Example 2 (source drill) [L9 s11].** $S = \begin{pmatrix}3 & 1\\1 & 3\end{pmatrix}$. Then $(3-\lambda)^2 - 1 = 0$, so $\lambda^2 - 6\lambda + 8 = 0$ and **λ = 4, 2**; tr = 6.
- $v_1 = \tfrac{1}{\sqrt2}(1, 1)$, $v_2 = \tfrac{1}{\sqrt2}(1, -1)$, with $v_1^\top v_2 = 0$.
- EVR = 4/6 = **66.7%** and 2/6 = **33.3%**.
- *Why 45°?* Equal variances plus positive covariance make the cloud an ellipse symmetric about the line $x_2 = x_1$, so the longest axis lies along it.

**Example 3 [Added context, verified]: the curse in numbers.**

```python
for P in [2, 3, 5, 10, 20]:                                  # inscribed ball / cube volume
    print(P, round(math.pi ** (P / 2) / math.gamma(P / 2 + 1) / 2 ** P, 5))   # 0.7854 0.5236 0.16449 0.00249 0.0
rng = np.random.default_rng(0)
for P in [2, 10, 100, 1000]:                                 # relative contrast of distances
    pts, q = rng.random((500, P)), rng.random(P)
    d = np.linalg.norm(pts - q, axis=1)
    print(P, round((d.max() - d.min()) / d.min(), 3))        # 40.73 4.651 0.357 0.106
```

In 1,000 dimensions, the farthest of 500 random points is only about 11% farther than the nearest. "Nearest neighbour" has almost lost its meaning.

### 5. Visual aid

```
x2                PC1 (v1 = 0.657, 0.754): direction of maximal spread, λ1 = 15.07
 │            ●(7,9)
 │         ╱
 │   ●(5,5)            PC2 ⟂ PC1: residual spread, λ2 = 0.27
 │ ●(3,4)
 │●(1,2)
 └──────────────── x1      rotate axes → covariance becomes diagonal: diag(15.07, 0.27)
```

### 6. Common misconceptions and pitfalls
- *"PCA picks the best original features."* It builds mixtures of **all** features [L9 s61].
- *"PC2 is the second most predictive direction."* It's the second highest-**variance** direction; PCA never looks at y [L9 s20].
- *"Eigenvector signs matter."* $v$ and $-v$ describe the same axis.
- *"Skip centring; scikit-learn does it."* `PCA` centres automatically, but `TruncatedSVD` doesn't (Lesson 10.3), and a by-hand calculation must.

### 7. Check your understanding
1. Why does maximising $v^\top S v$ subject to $\lVert v\rVert = 1$ lead to an eigenvector?
2. Find the eigenvalues of $\begin{pmatrix}5 & 2\\2 & 2\end{pmatrix}$ and the EVR of PC1.
3. What happens to the scores' covariance matrix after PCA?

### 8. Key takeaways
- High dimensions empty out space and flatten distances [L9 s5].
- PCA = eigendecomposition of the covariance: $Sv = \lambda v$, $\operatorname{Var}(z_k) = \lambda_k$ [L9 s6–s8].
- Centre first; components are orthogonal and scores uncorrelated [L9 s9, s13].
- Max variance ⇔ min reconstruction error [L9 s6].

### 9. Sources
[L9 s2–s13]; [PDSH ch45]. Volume and concentration numbers, the sign note and the recap box: [Added context], verified by running.

---

## Lesson 10.2: Explained variance, scree plots and the scaling prerequisite

### 1. Learning objectives
- Compute explained variance ratios (EVR) and choose K by the elbow, a cumulative threshold, Kaiser's rule, or CV.
- Explain why PCA must usually run on standardised data (correlation-matrix PCA).
- Use `PCA(n_components=...)` (an integer or a variance fraction) and read its attributes.

### 2. Why this matters
PCA gives you P components; the analyst decides how many to keep. Different rules give different answers [L9 s15]. And unscaled PCA can produce a "first component" that is just the feature with the biggest unit [L9 s19].

### 3. Core explanation

**Explained variance [L9 s14]:**
$$\text{EVR}_k = \frac{\lambda_k}{\sum_{j=1}^P \lambda_j},\qquad \text{CumEVR}(K) = \frac{\sum_{k=1}^K\lambda_k}{\sum_{j=1}^P\lambda_j}\ \nearrow 1 .$$

**Choosing K [L9 s14, s55]:**

| Rule | Keep | Typical use |
|---|---|---|
| Elbow / scree (Cattell) | up to where the λ curve flattens | exploration |
| Cumulative threshold | smallest K with CumEVR ≥ α (0.90, 0.95, 0.99) | compression |
| Kaiser–Guttman | λ > 1 (standardised data only: "more than one original variable's worth") | quick screening |
| **Supervised CV** | K maximising the downstream CV score | prediction pipelines (Lesson 10.5) |

**Scaling [L9 s19].** PCA maximises raw variance. Income in dollars (variance ~10⁸) versus age in years (~10²) makes PC1 almost exactly "income". Unless features share natural units, standardise first. PCA on standardised data equals the eigendecomposition of the **correlation** matrix $R = D^{-1/2} S D^{-1/2}$ [L9 s19].

**scikit-learn `PCA` [L9 s17].**
- `n_components`: an integer K, or a float in (0, 1) meaning "the smallest K reaching this cumulative variance";
- `whiten=True` rescales the scores to unit variance;
- `svd_solver`: `'auto'`, `'full'`, `'covariance_eigh'`, `'arpack'`, `'randomized'`;
- attributes: `components_` (rows = eigenvectors), `explained_variance_` (λ), `explained_variance_ratio_`, `n_components_`.

**Two warnings [L9 s20].**
- PCA is **unsupervised**: maximal variance needn't align with class separation.
- Centring densifies sparse data (Lesson 10.3).

### 4. Worked examples

**Example 1 (source drill) [L9 s15]: five standardised eigenvalues** $\lambda = (3.20, 1.20, 0.40, 0.15, 0.05)$, which sum to 5 = P.

| PC | λ | EVR | Cumulative | Kaiser (λ > 1) |
|---|---|---|---|---|
| 1 | 3.20 | 0.64 | 0.64 | ✓ |
| 2 | 1.20 | 0.24 | 0.88 | ✓ |
| 3 | 0.40 | 0.08 | 0.96 | |
| 4 | 0.15 | 0.03 | 0.99 | |
| 5 | 0.05 | 0.01 | 1.00 | |

Kaiser says **K = 2** (88%); the 90% rule says **K = 3** (96%); the elbow sits after PC2–PC3. For a 2-D visual exploration, K = 2 is natural. For a production model, choose K by CV rather than by any variance rule (Lesson 10.5).

**Example 2 (source) [L9 s16, s18–s19]: the wine data, scaled vs unscaled.**

```python
Xw, yw = load_wine(return_X_y=True)
pw = PCA().fit(StandardScaler().fit_transform(Xw))
cum = np.cumsum(pw.explained_variance_ratio_)
print(pw.explained_variance_ratio_[:3].round(3), round(cum[2], 3))      # [0.362 0.192 0.111] 0.665
print(int(np.argmax(cum >= 0.90)) + 1, int((pw.explained_variance_ > 1).sum()))   # 8 3  (90% rule, Kaiser)

pu = PCA().fit(Xw)                                                       # NO scaling
print(round(pu.explained_variance_ratio_[0], 4),
      load_wine().feature_names[np.abs(pu.components_[0]).argmax()])     # 0.9981 proline

X_tr, X_te, y_tr, y_te = train_test_split(Xw, yw, test_size=0.3, random_state=42, stratify=yw)
sc = StandardScaler().fit(X_tr)
acc13 = LogisticRegression(max_iter=1000).fit(sc.transform(X_tr), y_tr).score(sc.transform(X_te), y_te)
pca3 = PCA(n_components=3).fit(sc.transform(X_tr))
acc3 = LogisticRegression(max_iter=1000).fit(pca3.transform(sc.transform(X_tr)), y_tr).score(
    pca3.transform(sc.transform(X_te)), y_te)
print(round(acc13, 4), round(acc3, 4), round(pca3.explained_variance_ratio_.sum(), 4))   # 0.9815 0.9815 0.6595
```

Interpretation:
- **Scaled:** the first 3 components hold **66.5%** of the variance, and 8 components are needed for 90%, which compresses 13 → 8 (38%). This matches the slide's scree reading [L9 s16].
- **Unscaled:** PC1 "explains" **99.8%**, and it's just **proline** (measured in the hundreds to thousands), which dwarfs every other feature. That's the scaling trap of [L9 s19] on real data.
- **Lab [L9 s18]:** 3 orthogonal components (66% of the variance) classify the test wines exactly as well as all 13 features (98.15%), so 77% fewer inputs cost nothing here.

**Example 3 (source) [L9 s17]: a variance-fraction `n_components` on the scaled toy.**

```python
p95 = PCA(n_components=0.95).fit(StandardScaler().fit_transform(X))
print(p95.n_components_, p95.explained_variance_ratio_.round(4), p95.components_.round(3))   # 1 [0.9824] [[0.707 0.707]]
```

After standardising, both features have variance 1, so PC1 points at 45° (0.707, 0.707) instead of (0.657, 0.754) [L9 s17]. One component already passes 95%.

### 5. Visual aid

```
λ_k ▲
3.2 █
    █
1.2 █ █            ← Kaiser line at λ = 1
0.4 █ █ █
    █ █ █ ▄ ▁      elbow after PC2–3
    └─────────── k   cumulative: 64% → 88% → 96% → 99% → 100%
```

### 6. Common misconceptions and pitfalls
- *"Keep components until 95%; that's the right K."* It's a compression rule, not a prediction rule. Use CV for models.
- *"Kaiser works on raw data."* Only on standardised data (the λ > 1 benchmark assumes unit variances).
- *"High EVR on PC1 means strong structure."* Not if PC1 is just one big-unit feature (unscaled wine: 99.8% proline).

### 7. Check your understanding
4. λ = (2.5, 1.5, 0.6, 0.3, 0.1). What K does each rule give: Kaiser, 90%, 95%?
5. Why does unscaled PCA on wine give PC1 ≈ proline?
6. What does `PCA(n_components=0.9)` do?

### 8. Key takeaways
- EVR = λ_k/Σλ; choose K by elbow, cumulative threshold, Kaiser (standardised only) or CV [L9 s14–s15, s55].
- Standardise unless units are shared (correlation PCA) [L9 s19].
- Wine: 3 PCs = 66.5%, 8 PCs ≥ 90%; 3 PCs classify as well as 13 features [L9 s16, s18].

### 9. Sources
[L9 s14–s20]; [PDSH ch45]. Unscaled-wine demonstration and the K-rule commentary: [Added context], verified by running.

---

## Module summary
High dimensions empty out space and flatten distances, which is the curse that motivates reduction (10.1). PCA rotates centred data onto its eigenvector axes; each component's variance is its eigenvalue. The by-hand 4-point example (λ = 15.07, 0.27; 98.3%) matches scikit-learn exactly. The number of components is a choice (elbow, threshold, Kaiser, or CV), and scaling is a prerequisite: unscaled wine "explains" 99.8% with one feature, proline (10.2). SVD computes PCA stably, Truncated SVD handles sparse text, Incremental PCA handles streams, and Kernel PCA unrolls curved structure. The slide's LSA toy has wrong singular values (3.925/2.828, not 3.82/2.41) (10.3). t-SNE maps local neighbourhoods to 2-D with heavy-tailed similarities: read clusters, not distances, and never use it as a model feature (10.4). Finally, reconstruction error equals the discarded eigenvalues. PCA belongs inside pipelines, with K tuned by CV (10 of 30 components on breast cancer). The slide's "75% on noise" leakage claim fails (≈ chance), because unsupervised steps can't leak labels. That's the decisive contrast with M09's supervised selection (10.5).

## Practice problems

**P10.1 (recall).** Choose a method: (a) 2-D visual map of 5,000 customer embeddings; (b) compress 300 correlated macro indicators before a regression; (c) reduce a 2 M × 50 k sparse click matrix; (d) separate two interleaved spirals for a linear classifier; (e) reduce features while keeping regulator-readable variables.

**P10.2 (calculation: PCA).** $X$ = (2, 0), (0, 2), (4, 4), (6, 6). Compute the covariance matrix, the eigenvalues, PC1, and the EVR of PC1.

**P10.3 (calculation: EVR rules).** λ = (2.5, 1.5, 0.6, 0.3, 0.1) from standardised data. Give K for Kaiser, 90% and 95%, and say which you'd use for a 2-D plot and which for a model.

**P10.4 (application).** On `load_digits`, plot cumulative EVR, report K for 80/90/95%, and reconstruct one digit from K = 10 and K = 30 components. How many pixels' worth of information does each keep?

**P10.5 (analysis: scaling).** On wine, compare logistic regression accuracy (5-fold CV) for: PCA(2) without scaling, PCA(2) with scaling, and LDA(2) with scaling. Explain the ranking.

**P10.6 (debugging).** Find the problems:
```python
# ⚠ contains intentional bugs
Z = PCA(n_components=10).fit_transform(X)                         # (a) X = TF-IDF sparse matrix, 200k terms
X_tr, X_te = train_test_split(Z)                                  # (b)
emb = TSNE(2).fit(X_train); emb.transform(X_test)                 # (c)
PCA(n_components=0.95).fit(X_mixed_units)                         # (d) income (VND) + age + ratio features
```

**P10.7 (analysis: leakage experiment).** Repeat M09's noise experiment with `SelectKBest(k=20)` and with `PCA(20)`, both leaky and guarded, on N = 200, P = 2000. Report all four CV accuracies and explain the pattern in two sentences.

**P10.8 (open-ended).** A Vietnamese e-commerce firm has 120 behavioural features per customer (sessions, category views, basket stats) and wants (a) a segmentation map for marketing and (b) a churn model. Recommend a reduction strategy for each goal, with justification, pitfalls and validation.

## Full solutions

> [!success]- P10.1 solution
> (a) **t-SNE or UMAP** (exploratory map; UMAP if new customers must be placed later). (b) **Standardised PCA** inside the regression pipeline, with K tuned by CV. (c) **TruncatedSVD** (sparse; never centre). (d) **KernelPCA (RBF)**, tuning γ. (e) **Feature selection** (M09), not reduction: components aren't readable variables [L9 s61].

> [!success]- P10.2 solution
> Mean (3, 3); centred: (−1, −3), (−3, −1), (1, 1), (3, 3).
> $s_{11} = (1+9+1+9)/3 = 6.667$; $s_{22}$ = same = 6.667; $s_{12} = (3+3+1+9)/3 = 5.333$.
> λ = 6.667 ± 5.333, so **12.0 and 1.333**. PC1 = $(1, 1)/\sqrt2$ (equal variances, positive covariance). EVR₁ = 12/13.333 = **90%**.
> ```python
> P = PCA().fit(np.array([[2, 0], [0, 2], [4, 4], [6, 6]], dtype=float))
> print(P.explained_variance_.round(3), P.explained_variance_ratio_.round(3), P.components_[0].round(3))
> # [12.  1.333] [0.9 0.1] [0.707 0.707]
> ```

> [!success]- P10.3 solution
> EVR = 0.50, 0.30, 0.12, 0.06, 0.02; cumulative = 0.50, 0.80, 0.92, 0.98, 1.00.
> **Kaiser:** K = 2 (λ > 1). **90%:** K = 3. **95%:** K = 4.
> For a 2-D plot, use PC1–PC2 (80% of the variance, so say what's lost). For a model, tune K by CV (Lesson 10.5); the variance rules are only starting points.

> [!success]- P10.4 solution
> ```python
> import matplotlib.pyplot as plt
> d = load_digits().data
> cum = np.cumsum(PCA().fit(d).explained_variance_ratio_)
> print([int(np.argmax(cum >= a)) + 1 for a in (0.80, 0.90, 0.95)])     # [13, 21, 29]
> fig, axes = plt.subplots(1, 3, figsize=(6, 2))
> for ax, K in zip(axes, [None, 10, 30]):
>     img = d[0] if K is None else PCA(K).fit(d).inverse_transform(PCA(K).fit(d).transform(d[:1]))[0]
>     ax.imshow(img.reshape(8, 8), cmap="gray"); ax.set_title("original" if K is None else f"K={K}"); ax.axis("off")
> ```
> 80% needs **13**, 90% needs **21**, and 95% needs **29** of the 64 components. K = 10 gives a blurry but recognisable digit; K = 30 is close to the original. With 10 numbers instead of 64 pixels you keep the shape, and that's PCA as compression [PDSH ch45].

> [!success]- P10.5 solution
> ```python
> runs = {"PCA2 no scaling": Pipeline([("pca", PCA(2)), ("clf", LogisticRegression(max_iter=5000))]),
>         "PCA2 scaled": Pipeline([("s", StandardScaler()), ("pca", PCA(2)), ("clf", LogisticRegression(max_iter=1000))]),
>         "LDA2 scaled": Pipeline([("s", StandardScaler()), ("lda", LinearDiscriminantAnalysis(n_components=2)),
>                                  ("clf", LogisticRegression(max_iter=1000))])}
> print({k: round(float(cross_val_score(v, Xw, yw, cv=5).mean()), 3) for k, v in runs.items()})
> # {'PCA2 no scaling': 0.697, 'PCA2 scaled': 0.955, 'LDA2 scaled': 0.983}
> ```
> Ranking: **LDA2 scaled (0.983) > PCA2 scaled (0.955) ≫ PCA2 unscaled (0.697)**. Unscaled PC1 is essentially proline, so most of the class information in the other 12 features is lost. Scaled PCA keeps the main variance structure, which happens to separate the cultivars well. LDA explicitly maximises class separation.

> [!success]- P10.6 solution
> (a) Standard PCA centres the sparse matrix, which densifies it (memory blow-up). Use `TruncatedSVD` [L9 s25].
> (b) PCA was fitted on all rows before splitting (leakage in principle). Split first, then fit the scaler and PCA on the training set inside a pipeline [L9 s56].
> (c) `TSNE` has no `.transform()` for new points; `fit` then `transform` raises `AttributeError`. Use PCA/UMAP for out-of-sample embedding [L9 s46].
> (d) Mixed units: VND income dominates the variance. Standardise first [L9 s19].

> [!success]- P10.7 solution
> ```python
> from sklearn.feature_selection import SelectKBest, f_classif
> rng = np.random.default_rng(3)
> Xn, yn = rng.standard_normal((200, 2000)), rng.integers(0, 2, 200)
> clf = LogisticRegression(max_iter=1000)
> res = {"select leaky": cross_val_score(clf, SelectKBest(f_classif, k=20).fit_transform(Xn, yn), yn, cv=5).mean(),
>        "select guarded": cross_val_score(Pipeline([("s", SelectKBest(f_classif, k=20)), ("m", clf)]), Xn, yn, cv=5).mean(),
>        "pca leaky": cross_val_score(clf, PCA(20, svd_solver="full").fit_transform(Xn), yn, cv=5).mean(),
>        "pca guarded": cross_val_score(Pipeline([("p", PCA(20, svd_solver="full")), ("m", clf)]), Xn, yn, cv=5).mean()}
> print({k: round(float(v), 2) for k, v in res.items()})
> # {'select leaky': 0.78, 'select guarded': 0.49, 'pca leaky': 0.54, 'pca guarded': 0.56}
> ```
> "Select leaky" reaches **0.78** on pure noise; the other three sit at chance (0.49–0.56). *Two sentences:* the supervised selector saw every row's label and kept the noise features that happened to correlate with them, so CV measured its own coincidences. PCA never sees labels, so fitting it on all rows can't manufacture predictive signal, though it should still live inside the pipeline.

> [!success]- P10.8 model answer
> **(a) Segmentation map.** Standardise; optional PCA to ~20–30 components (denoise; check the cumulative EVR); then **UMAP** (or t-SNE) to 2-D for the map. Pitfalls: don't read inter-cluster distances or cluster sizes; try several seeds and perplexities/neighbour counts; colour by known attributes (spend, tenure) to interpret. If segments must be assigned to *new* customers, cluster in the PCA space (k-means) and use UMAP only for display.
> **(b) Churn model.** A pipeline of scaler → PCA (K tuned by CV) → classifier, compared against feature selection (M09) and a no-reduction baseline. If marketing needs explanations ("why will this customer churn?"), prefer selection: components are mixtures. Validate on a later time period, with all fitting inside folds.

## Answer key: Check your understanding

> [!success]- Answers 1–15
> 1. The Lagrangian's stationarity condition is $Sv = \lambda v$, so the maximiser is the eigenvector with the largest eigenvalue, and the variance achieved is λ [L9 s8].
> 2. tr = 7, det = 10 − 4 = 6, so λ² − 7λ + 6 = 0 gives **λ = 6, 1**; EVR₁ = 6/7 = **85.7%**.
> 3. It becomes **diagonal**: the scores are uncorrelated, with variances λ₁, λ₂, … [L9 s13].
> 4. EVR = 0.50, 0.30, 0.12, 0.06, 0.02. Kaiser K = 2; 90% → K = 3 (0.92); 95% → K = 4 (0.98).
> 5. Proline's values are in the hundreds to thousands, so its variance dwarfs everything else and PCA, maximising raw variance, aligns PC1 with it [L9 s19].
> 6. It keeps the smallest number of components whose cumulative EVR is at least 90% [L9 s17].
> 7. λ = σ²/(N−1) = (400, 100, 25)/100 = **4, 1, 0.25**; EVR₁ = 4/5.25 = **76.2%**.
> 8. PCA centres the data, turning almost all the zeros into non-zeros, so the matrix becomes dense and won't fit in memory. Use TruncatedSVD [L9 s25].
> 9. $z_1 = (0, 10) \cdot (0.8, 0.6) = 6$, so $\hat x = 6(0.8, 0.6) = (4.8, 3.6)$.
> 10. Roughly the number of effective nearest neighbours each point considers [L9 s44].
> 11. Its heavy tail gives moderate distances more probability, which pushes dissimilar points apart and relieves the crowding of many neighbours into 2-D [L9 s40].
> 12. It has no `.transform()`: embedding a new point requires re-running the whole optimisation [L9 s46].
> 13. SSE = (N−1)(λ₂ + λ₃) = 10 × 4 = **40**.
> 14. PCA never uses y, so it can't learn which directions correlate with the (random) validation labels.
> 15. At most **3** (C − 1).

## Glossary

| Term (Vietnamese) | Meaning | Source |
|---|---|---|
| Dimensionality reduction (giảm chiều dữ liệu) | map P features to K ≪ P new coordinates | [L9 s2] |
| Curse of dimensionality | sparsity and distance concentration in high dimensions | [L9 s5] |
| Covariance matrix S | $X_c^\top X_c/(N-1)$; variances on the diagonal | [L9 s7] |
| Eigenvalue / eigenvector (trị riêng / vectơ riêng) | $Sv = \lambda v$: scale / direction | [L9 s8] |
| Principal component (thành phần chính) | eigenvector of S; its score variance = λ | [L9 s8] |
| Explained variance ratio | $\lambda_k/\sum\lambda_j$ | [L9 s14] |
| Scree plot / elbow | λ vs k; keep up to the bend | [L9 s14] |
| Kaiser–Guttman rule | keep λ > 1 on standardised data | [L9 s14] |
| Correlation-matrix PCA | PCA on standardised data | [L9 s19] |
| Whitening | rescale scores to unit variance | [L9 s17] |
| SVD (phân tích giá trị suy biến) | $X = U\Sigma V^\top$ | [L9 s23] |
| Eckart–Young theorem | truncated SVD = best rank-K approximation | [L9 s24] |
| Truncated SVD / LSA | uncentred SVD for sparse text / latent topics | [L9 s25] |
| Incremental PCA | mini-batch PCA for out-of-core data | [L9 s30] |
| Kernel PCA | PCA in a kernel-induced feature space | [L9 s32] |
| Manifold hypothesis | data lie near a low-dimensional curved surface | [L9 s38] |
| t-SNE | KL-matching of Gaussian (high-D) and Student-t (low-D) similarities | [L9 s39–s43] |
| Perplexity | $2^{H(P_i)}$, the effective neighbour count | [L9 s44] |
| Crowding problem | too little room in 2-D for high-D neighbourhoods | [L9 s40] |
| UMAP | topological manifold embedding with `.transform()` | [L9 s47] |
| Reconstruction error | $\lVert x - \hat x\rVert^2$; mean = discarded λ's | [L9 s52] |
| LDA (as reduction) | supervised; maximises class separation; ≤ C − 1 components | [DPML] |
