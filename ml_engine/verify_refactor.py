import json, numpy as np, pandas as pd, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), 'ml_engine'))
import window_core as wc
import train_pipeline as tp  # heavy, only for comparison
import onnxruntime as ort

ROOT = os.path.abspath('models/exported')
norm = json.load(open(f'{ROOT}/st_gae_norm.json'))
scaler = json.load(open(f'{ROOT}/classifier_scaler.json'))
st = ort.InferenceSession(f'{ROOT}/st_gae.onnx', providers=['CPUExecutionProvider'])
clf = ort.InferenceSession(f'{ROOT}/fault_classifier.onnx', providers=['CPUExecutionProvider'])
mean = np.array(norm['mean'], np.float32).reshape(1, 1, 5, 8)
std = np.array(norm['std'], np.float32).reshape(1, 1, 5, 8)
order = norm['class_order']
sm = np.array(scaler['mean'], np.float32); ss = np.array(scaler['scale'], np.float32); ss = np.where(ss == 0, 1, ss)
_CLF_IN = clf.get_inputs()[0].name
CLASS_NAMES = wc.CLASS_NAMES

def predict(f86, wins):
    norm_w = (wins - mean) / std
    rec = st.run(None, {'window': norm_w.astype(np.float32)})[0]
    resid = np.mean((norm_w - rec) ** 2, axis=(1, 3))
    x86 = (f86[None] - sm) / ss
    x91 = np.concatenate([x86, resid], axis=1).astype(np.float32)
    probs = clf.run(None, {_CLF_IN: x91})[-1]
    probs_int = np.column_stack([probs[:, order.index(c)] for c in CLASS_NAMES])[0]
    return CLASS_NAMES[int(np.argmax(probs_int))], float(np.max(probs_int))

d = json.load(open('data/processed/twin_demo_corpus.json'))
wins_by_class = d['windows_by_class']
maxdiff = 0.0; pred_diff = 0; n = 0; correct = 0
for ci, cname in enumerate(d['class_names']):
    key = str(ci) if str(ci) in wins_by_class else ci
    for w in wins_by_class.get(key, []):
        arr = np.array(w, dtype=np.float32)
        df = pd.DataFrame(arr, columns=wc.FEATURES)
        starts = np.array([0])
        f86_a = tp.window_features(df, starts)[0]; wins_a = tp.node_tensor(df, starts)
        f86_b = wc.window_features(df, starts)[0]; wins_b = wc.node_tensor(df, starts)
        maxdiff = max(maxdiff, float(np.max(np.abs(f86_a - f86_b))), float(np.max(np.abs(wins_a - wins_b))))
        pa, _ = predict(f86_a, wins_a)
        pb, _ = predict(f86_b, wins_b)
        if pa != pb: pred_diff += 1
        if pa == cname: correct += 1
        n += 1
print(f'windows={n}  max_feature_diff={maxdiff:.3e}  pred_diff(train_pipeline vs window_core)={pred_diff}  correct_vs_label={correct}/{n}')
print('RESULT:', 'PASS (copy identical + predictions match)' if (maxdiff < 1e-4 and pred_diff == 0) else 'FAIL')
