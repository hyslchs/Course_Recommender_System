"""Pool displayed courses, hide provenance, and extract syllabus evidence for review.
The expressions below locate text for inspection, never score or rank courses.
"""
from frozen import *
patterns = {int(n):re.compile(p,re.I) for n,p in (line.split(" ",1) for line in r"""1 C[+][+]|Ｃ＋＋|C\s*Plus
2 編曲|配器|arrang
3 樞紐|pivot
4 字[體型]|typograph|字形|字設計
5 韓[語文]|韓國語
6 迴歸|回歸|regression|\bR\b|R語|R軟
7 民法|總則
8 金文|古文字|銘文|青銅|甲骨
9 線性|矩陣
10 睡眠|失眠|sleep|作息|睡覺
21 古蹟|老屋|歷史建築|踏查|田野|建築
22 展場|燈光|展覽|展示設計|照明
23 溝通|互動|交友|人際
24 手機|短影音|剪輯|短片|短視頻|Reels
25 記憶|同一性|自我|人格
26 長照|長期照|老人|高齡|照顧
27 口[語說]|會話|speak|oral|conversation
28 轉播|賽事|賽會|運動會|體育活動|體育新聞
29 舊衣|改造|修補|再生|回收|重製|再利用
31 人工智慧|\bAI\b|機器學習|深度學習
32 人工智慧|\bAI\b|機器學習|深度學習
33 心理
34 心理
36 圖表|視覺化|visuali|chart|繪圖
37 會計
38 口說|口語|會話|conversa|oral|habla
39 行為經濟|behavioral|展望理論|認知偏誤|心理
40 攝影|拍攝|相機
41 行銷|marketing
42 文法|語法|句型|文型
43 中譯英|口譯|中翻英|筆譯
44 統計|statist
46 會話|口語|初級|華語|漢語
47 烘焙|麵包|糕點|西點|蛋糕
48 supply chain|供應鏈|物流
49 簡報|法語|口語|oral|expos[ée]|法文
51 醫[護學療]|medical|health
52 台語|臺語|訪談|口述|典藏|資料庫|台灣話
54 土壤|肥料|施肥|植物營養|栽培|soil|農業
55 使用者|易用|介面|可用性|UX|usability
57 庫存|存貨|預測|統計|inventory
59 華語|中文教學|對外漢語|漢語教學
60 電話|聽力|聴解|聽解|聆聽|聽讀
61 語言處理|文本分析|文字探勘|反串|社群|語料|情感分析
62 都市|無障礙|通用設計|空間規劃|可及性
63 空[氣污]|污染|氣喘|流行病|環境健康
64 遊戲|角色|劇本|敘事|故事
65 機率|機器學習|probability|machine learning
66 問卷|信度|效度|SPSS|量表
67 證人|記憶|司法|法律心理|目擊
68 投影|聲音|即時|互動|音樂|影像
69 GIS|地理資訊|空間分析|疾病分布
70 食物|食品|餐飲|成本|攝影|美食
71 游泳|泳
73 微積分|微分|積分|calculus
74 貿易|trade
76 分子生物|基因|DNA
77 python
78 義大利|意大利|italian|會話|口語
79 \bR\b|R語|R軟|統計
82 電影|影片|film
85 無聊|乏味|boredom|虛無|倦怠
86 網頁|網站|HTML|CSS|web
88 會議|溝通|發言|引導|帶領|討論技巧
90 日語|日文
91 訪問|訪談|採訪|提問|面談|問話
92 情緒|情感|社會發展
94 錄音|收音|混音|音訊
95 莊子|逍遙遊|齊物論
96 反向|計分|資料處理|問卷|資料清理|量表|編碼
97 施工圖|製圖|設計圖|平面圖|CAD
99 excel|試算表|合併|自動化|清理|清洗|power query|資料處理
100 永續|時尚|sustainab|fashion""".splitlines())}

def methods(x):
    return {**{k:x[k][:5] for k in 'ABC'},
            **{k:read(base/(x['id']+'-'+s+'.json'))['ids'] for k,s in zip('DE','BC')}}

def pooled(x):
    q=x['id']
    return sorted(set().union(*methods(x).values()),key=lambda c:order('blind'+q,c))

def evidence(q,cid):
    title,obj,weeks=course(cid)
    body=obj+' / '+' / '.join(weeks)
    matches=list(patterns[int(q[1:])].finditer(body))
    hits=list(dict.fromkeys(m.group().lower() for m in matches))
    m=matches[0] if matches else None
    sample=body[max(0,m.start()-9):m.end()+13] if m else (obj or ' / '.join(weeks))[:21]
    return dict(id=cid,name=title,hits=hits,sample=sample)

if __name__=='__main__':
    pool={}
    for x in local:
        if 'skip' not in x:
            q=x['id']
            pool[q]=[evidence(q,c) for c in pooled(x)]
    save(base/'review.json',pool)
    print(len(pool),sum(map(len,pool.values())))
