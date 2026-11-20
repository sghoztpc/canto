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

