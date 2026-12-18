import json, os, subprocess, time, urllib.request

def run(cmd): return subprocess.run(cmd, capture_output=True, text=True)

srv = subprocess.Popen([os.path.abspath('.venv-light/Scripts/python.exe'), 'ml_engine/window_service.py'],
                       env={**os.environ, 'WINDOW_SERVICE_PORT': '8109'},
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
time.sleep(3)

d = json.load(open('data/processed/twin_demo_corpus.json'))
wins, labels = [], []
for ci, cn in enumerate(d['class_names']):
    for w in d['windows_by_class'].get(str(ci), []):
        wins.append(w); labels.append(cn)

heavy_code = r'''
import json, numpy as np, pandas as pd, sys, os
sys.path.insert(0, "ml_engine")
import train_pipeline as tp, window_core as wc, onnxruntime as ort
ROOT="models/exported"
norm=json.load(open(f"{ROOT}/st_gae_norm.json")); scaler=json.load(open(f"{ROOT}/classifier_scaler.json"))
st=ort.InferenceSession(f"{ROOT}/st_gae.onnx"); clf=ort.InferenceSession(f"{ROOT}/fault_classifier.onnx")
mean=np.array(norm["mean"],np.float32).reshape(1,1,5,8); std=np.array(norm["std"],np.float32).reshape(1,1,5,8)
order=norm["class_order"]; sm=np.array(scaler["mean"],np.float32); ss=np.array(scaler["scale"],np.float32); ss=np.where(ss==0,1,ss)
CN=["NORMAL","SINGLE_SENSOR_FAULT","THERMAL_EXPANSION_DRIFT","CABLE_OVERLOAD","JOINT_LOCKUP","MASTER_NODE_CUTOFF"]
def predict(f86,wins):
    nw=(wins-mean)/std; rec=st.run(None,{"window":nw.astype(np.float32)})[0]
    resid=np.mean((nw-rec)**2,axis=(1,3)); x86=(f86[None]-sm)/ss
    x91=np.concatenate([x86,resid],axis=1).astype(np.float32)
    probs=clf.run(None,{clf.get_inputs()[0].name:x91})[-1]
    pi=np.column_stack([probs[:,order.index(c)] for c in CN])[0]
    return CN[int(np.argmax(pi))]
d=json.load(open("data/processed/twin_demo_corpus.json"))
wins=[]; labels=[]
for ci,cn in enumerate(d["class_names"]):
    for w in d["windows_by_class"].get(str(ci),[]):
        wins.append(w); labels.append(cn)
out=[]
for w in wins:
    df=pd.DataFrame(np.array(w,dtype=np.float32),columns=wc.FEATURES)
    f86=tp.window_features(df,np.array([0]))[0]; wins_t=tp.node_tensor(df,np.array([0]))
    out.append(predict(f86,wins_t))
print("__HEAVY__"+json.dumps(out))
'''
r = run([os.path.abspath('.venv-ml/Scripts/python.exe'), '-c', heavy_code])
heavy = json.loads(r.stdout.split('__HEAVY__')[1])

req = urllib.request.Request('http://127.0.0.1:8109/predict',
    data=json.dumps({'window': wins}).encode(), headers={'Content-Type': 'application/json'})
res = json.loads(urllib.request.urlopen(req, timeout=120).read())
light = [x['prediction'] for x in res['results']]
match = sum(1 for a, b in zip(light, heavy) if a == b)
acc_light = sum(1 for p, l in zip(light, labels) if p == l) / len(labels)
acc_heavy = sum(1 for p, l in zip(heavy, labels) if p == l) / len(labels)
print(f"windows={len(wins)}")
print(f"light(HTTP, .venv-light) == heavy(train_pipeline): {match}/{len(wins)}")
print(f"accuracy  light={acc_light:.4f}  heavy={acc_heavy:.4f}")
srv.terminate()
print("RESULT:", "PASS - light venv (numpy/onnxruntime/pandas only) runs the service and matches heavy"
      if match == len(wins) else "FAIL")
