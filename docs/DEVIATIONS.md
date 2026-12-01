# DEVIATIONS from the thesis

One bullet per deviation: what differs, why.

- Thesis formulas were WMF images; definitions in `docs/SPEC.md` §3 are reconstructed from the text and checked against the thesis' numeric examples.
- Thesis table 4.1 values are inconsistent with its stated D=0.01; the app computes real values and shows thesis numbers only as reference.
- Thesis Python stack (NumPy/SciPy, PyTorch, mpi4py, CUDA, Streamlit, SQLite) is mapped to TypeScript on Cloudflare (Workers, D1, R2, Durable Objects, browser Web Workers); ML/RL (thesis: PyTorch) is trained with a hand-written TypeScript trainer (MLP + Adam, PPO) running on Cloudflare Workflows — owner decision to keep everything on Cloudflare; models are small enough for CPU training.
- FEM, AdaptiveFEM, FVM, BEM and RCWA are method-catalog entries only (`executable: false`): the Decision Engine chooses among executable methods (FDM, AdaptiveFDM, FDTD, TMM). For planar stacks RCWA reduces to TMM, so P5 runs TMM and keeps the thesis' `harmonics` parameter for compatibility.
