【進階繪圖指引 v1】

draw_figure 的基本寫法（點、線段、多邊形、圓、函數、文字、樣式、色票…）在工具說明裡；這篇是進階功能與常見圖的畫法。用到 3D、混合曲線、漸層、SVG 片段時一定要先讀這篇。

## 1. 3D
- 斜投影（簡單）：`axes3d: {length, labels}` 畫 3D 坐標軸；元素用 `{type:"point3d", at:[x,y,z], name}`、`{type:"segment3d", from, to}`、`{type:"polygon3d", points:[...]}`（from、to、points 可以用 point3d 的名稱）。
- 可旋轉的正投影：給 `view3d: {azimuth: 30, elevation: 25}`（度），或畫曲面、空間曲線時自動用。
- 曲面 z = f(x, y)：`{type:"surface", expr:"x^2-y^2", x:[-2,2], y:[-2,2], grid?:24}`；空間曲線：`{type:"curve3d", x:"cos(t)", y:"sin(t)", z:"t/4", t:[0, 12]}`。搭配 `axes3d: true`。
- 3D 圖不用給 view；文字標籤用 point3d 的 label。

## 2. 混合曲線（混合環、混合線）
- 每一段可以是直線或曲線，曲線一定通過每個點。`curve:true` 全部是曲線；`curve:[true,false,…]` 指定每一段（第 i 段是第 i 點到下一點）。
- 兩邊都是曲線的點預設圓順、直線接曲線的點預設尖角；`corners:[序號…]` 設成尖角（愛心的尖端、葉子的兩端）、`smooth:[序號…]` 設成圓順（跑道的直道轉彎道）。
- `{type:"polygon", points:[...], curve:true}`：平滑的封閉曲線（細胞、器官輪廓、雲、透鏡）；`curve:[false,true,false,false]`：一邊彎的多邊形。
- `{type:"polyline", points:[...], curve?:true, arrow?:"end|start|both", arc?:true, label?}`：曲線、彎的箭頭（河流、軌跡）；`arc:true` 且剛好 3 點時是通過 3 點的正圓弧。

## 3. 配色與漸層
- 一張圖用 2～5 個色系；區域、背景用 1～3 階，線、重點、文字用 5～7 階；同一類東西用同一個色系；一層比一層深（濃度、深度、層次）時沿著同一個色系的階數排，例如 blue-1、blue-3、blue-5。
- 漸層填色（只用在 polygon、regular、circle、ellipse、rect）：`style.fill` 寫成物件——`{type:"linear", angle:90（度：0 由左到右、90 由下到上）, colors:["blue-1","blue-6"]}` 或 `{type:"radial", colors:["yellow-1","orange-5"], center?:[0.5,0.5]（0～1，圖形範圍內的位置）}`，2～5 個顏色。適合溫度、濃度、光照、深淺的變化。

## 4. SVG 片段（DSL 畫不出來的效果）
- DSL 畫得出來的就用 DSL（座標、函數圖、會動的點要精準）；片段只補特效、裝飾、複雜的圖示：發光、陰影、模糊、花紋、遮罩、圖示（燈泡、火焰、心臟）。
- 寫法：`{type:"svg", content:"<svg> 裡面的內容", at?:[x,y] 或點的名稱, rotate?:度（逆時針）, scale?:倍數, opacity?:0～1}`。沒有 style：透明度寫在 opacity。
  - 有 at：片段用自己的像素座標（y 朝下），(0,0) 對準 at；rotate、scale 以 at 為中心。先畫一個以 (0,0) 為中心的圖示，再用 at 擺到位置上。
  - 沒有 at：用整張畫布的像素座標（左上角 0,0，寬高是 width、height，預設 480×360），適合當背景；這時不能用 rotate、scale。
  - 照 elements 的順序疊（後面的蓋前面的）；其他元素的標籤一律在最上面。
- 動畫：at、rotate、scale、opacity 可以寫成 t 的式子，片段跟著動（例如 `scale:"t"` 從 0 放大出現）；片段裡不能寫 <animate> 這類動畫元素。
- 可以用：g、defs、path、rect、circle、ellipse、line、polyline、polygon、text、tspan、textPath、linearGradient、radialGradient、stop、pattern、mask、clipPath、marker、filter 與 fe…（不含 feImage）、use、title、desc。
- 不能用：<svg>（不要包，只放裡面的內容）、script、style、image、foreignObject、a、動畫元素、on… 事件、xmlns。href、url() 只能指片段裡的 id（`href="#a"`、`url(#glow)`），不能連到外面。id 只用英文字母、數字、_ . -。
- 要是完整的 XML：標籤成對、屬性值有引號；文字裡的 & 寫成 &amp;、< 寫成 &lt;。最多 50,000 字，一張圖最多 10 個片段。
- 片段裡的 $…$ 不會轉成公式；公式、標籤用 DSL 的 text。
- 寫錯時工具回錯誤（不畫、不算次數），照說明改好再呼叫。

發光的球放在函數圖上（動畫時把 at 寫成 `["2*t-3", "sin(2*t-3)"]`，球就沿著曲線走）：
```json
{"view":{"xMin":-4,"xMax":4,"yMin":-1.5,"yMax":1.5},"axes":{"x":true,"y":true},"elements":[{"type":"function","expr":"sin(x)"},{"type":"svg","at":[1,0.84],"content":"<defs><filter id=\"glow\" x=\"-1\" y=\"-1\" width=\"3\" height=\"3\"><feGaussianBlur stdDeviation=\"4\"/></filter></defs><circle r=\"10\" fill=\"#facc15\" filter=\"url(#glow)\"/><circle r=\"6\" fill=\"#f59e0b\"/>"}]}
```
有陰影的卡片，上面的字用 DSL 的 text：
```json
{"view":{"xMin":0,"xMax":6,"yMin":0,"yMax":4},"elements":[{"type":"svg","at":[3,2],"content":"<defs><filter id=\"shadow\"><feDropShadow dx=\"3\" dy=\"4\" stdDeviation=\"3\" flood-opacity=\"0.35\"/></filter></defs><rect x=\"-60\" y=\"-30\" width=\"120\" height=\"60\" rx=\"10\" fill=\"white\" stroke=\"#1f2937\" filter=\"url(#shadow)\"/>"},{"type":"text","at":[3,2],"text":"細胞膜"}]}
```

## 5. 常見圖的畫法（下面的 spec 都實際畫過）
力圖（自由體圖）：物體用 rect，力從作用點畫有箭頭的線段，長度表示大小，標籤寫在箭頭旁。
```json
{"view":{"xMin":-1,"xMax":7,"yMin":-2.5,"yMax":4},"elements":[{"type":"segment","from":[-1,0],"to":[7,0]},{"type":"rect","from":[2,0],"to":[4,1.5],"style":{"fill":"blue-1"}},{"type":"segment","from":[3,0.75],"to":[3,3.2],"arrow":"end","label":"$N$","style":{"color":"green-6","width":2}},{"type":"segment","from":[3,0.75],"to":[3,-1.8],"arrow":"end","label":"$mg$","style":{"color":"red-6","width":2}},{"type":"segment","from":[3,0.75],"to":[5.8,0.75],"arrow":"end","label":"$F$","style":{"color":"blue-6","width":2}},{"type":"segment","from":[3,0.75],"to":[1.2,0.75],"arrow":"end","label":"$f$","style":{"color":"orange-6","width":2}}]}
```
電路：導線用線段圍成迴路，電阻用白底的 rect，電池用一長一短兩條線，元件名稱用 text。
```json
{"view":{"xMin":-1,"xMax":7,"yMin":-1,"yMax":5},"elements":[{"type":"segment","from":[0,0],"to":[6,0]},{"type":"segment","from":[6,0],"to":[6,4]},{"type":"segment","from":[6,4],"to":[3.6,4]},{"type":"segment","from":[2.4,4],"to":[0,4]},{"type":"segment","from":[0,4],"to":[0,2.4]},{"type":"segment","from":[0,1.6],"to":[0,0]},{"type":"rect","from":[2.4,3.7],"to":[3.6,4.3],"style":{"fill":"white"}},{"type":"text","at":[3,4.8],"text":"$R$"},{"type":"segment","from":[-0.6,2.4],"to":[0.6,2.4],"style":{"width":2}},{"type":"segment","from":[-0.3,1.6],"to":[0.3,1.6],"style":{"width":4}},{"type":"text","at":[-0.9,2],"text":"$E$"}]}
```
光路（凸透鏡）：透鏡用 `curve:true` 的封閉曲線，光軸用長虛線，光線用有箭頭的線段，焦點用點。
```json
{"view":{"xMin":-6,"xMax":6,"yMin":-3,"yMax":3},"elements":[{"type":"segment","from":[-6,0],"to":[6,0],"style":{"dashed":"long","color":"gray-5"}},{"type":"polygon","points":[[0,2.4],[0.35,0],[0,-2.4],[-0.35,0]],"curve":true,"style":{"fill":"teal-1","color":"teal-6"}},{"type":"point","at":[-2,0],"label":"$F$","labelPos":"s"},{"type":"point","at":[2,0],"label":"$F'$","labelPos":"s"},{"type":"segment","from":[-5,1.2],"to":[0,1.2],"arrow":"end","style":{"color":"orange-6"}},{"type":"segment","from":[0,1.2],"to":[5,-1.8],"arrow":"end","style":{"color":"orange-6"}}]}
```
數線：一條有箭頭的線段，刻度用點的標籤；解集合用粗的色段，端點用空心（白底小圓）或實心的點。
```json
{"width":480,"height":160,"view":{"xMin":-5,"xMax":5,"yMin":-1,"yMax":1,"aspect":"fit"},"elements":[{"type":"segment","from":[-4.8,0],"to":[4.8,0],"arrow":"end"},{"type":"point","at":[-3,0],"label":"-3","labelPos":"s"},{"type":"point","at":[0,0],"label":"0","labelPos":"s"},{"type":"point","at":[3,0],"label":"3","labelPos":"s"},{"type":"segment","from":[-1,0],"to":[2,0],"style":{"color":"red-6","width":5}},{"type":"circle","center":[-1,0],"radius":0.12,"style":{"fill":"white","color":"red-6","width":2}},{"type":"circle","center":[2,0],"radius":0.12,"style":{"fill":"red-6","color":"red-6"}}]}
```
尺規作圖（垂直平分線）：作圖痕跡用淡色的弧，交點用 hidden 的點命名，再畫直線。
```json
{"view":{"xMin":-4,"xMax":4,"yMin":-3.5,"yMax":3.5},"elements":[{"type":"point","at":[-2,0],"name":"A","label":"A","labelPos":"w"},{"type":"point","at":[2,0],"name":"B","label":"B","labelPos":"e"},{"type":"segment","from":"A","to":"B"},{"type":"arc","center":"A","radius":3,"start":20,"end":70,"style":{"color":"gray-4"}},{"type":"arc","center":"A","radius":3,"start":-70,"end":-20,"style":{"color":"gray-4"}},{"type":"arc","center":"B","radius":3,"start":110,"end":160,"style":{"color":"gray-4"}},{"type":"arc","center":"B","radius":3,"start":200,"end":250,"style":{"color":"gray-4"}},{"type":"point","at":[0,2.236],"name":"P","label":"P"},{"type":"point","at":[0,-2.236],"name":"Q","label":"Q","labelPos":"s"},{"type":"line","through":["P","Q"],"style":{"color":"blue-6"}}]}
```
統計圖（長條圖）：兩軸尺度不同時 `aspect:"fit"`，給 axes 與 step，長條用 rect、數字用 text。
```json
{"view":{"xMin":0,"xMax":5,"yMin":0,"yMax":40,"aspect":"fit"},"axes":{"x":{"label":"班級","step":1},"y":{"label":"人數","step":10},"grid":true},"elements":[{"type":"rect","from":[0.6,0],"to":[1.4,25],"style":{"fill":"blue-3"}},{"type":"rect","from":[1.6,0],"to":[2.4,32],"style":{"fill":"blue-3"}},{"type":"rect","from":[2.6,0],"to":[3.4,18],"style":{"fill":"blue-3"}},{"type":"rect","from":[3.6,0],"to":[4.4,28],"style":{"fill":"blue-3"}},{"type":"text","at":[1,27],"text":"25"},{"type":"text","at":[2,34],"text":"32"},{"type":"text","at":[3,20],"text":"18"},{"type":"text","at":[4,30],"text":"28"}]}
```
生物輪廓（細胞）：外形用 `curve:true` 的不規則封閉曲線，胞器用 ellipse，名稱用有箭頭的線段指過去。
```json
{"view":{"xMin":-5,"xMax":6,"yMin":-3.5,"yMax":3.5},"elements":[{"type":"polygon","points":[[-3.5,0],[-2.5,2.4],[0,3],[2.8,2.2],[3.6,0],[2.6,-2.3],[0,-3],[-2.7,-2.2]],"curve":true,"style":{"fill":"green-1","color":"green-6"}},{"type":"ellipse","center":[0.3,0.2],"rx":1.2,"ry":0.9,"style":{"fill":"purple-2","color":"purple-6"}},{"type":"ellipse","center":[-1.8,-1.2],"rx":0.6,"ry":0.3,"rotate":30,"style":{"fill":"orange-2","color":"orange-6"}},{"type":"segment","from":[3.4,1.6],"to":[0.9,0.6],"arrow":"end"},{"type":"text","at":[4.6,1.8],"text":"細胞核"},{"type":"segment","from":[-3.8,-2.8],"to":[-2.2,-1.4],"arrow":"end"},{"type":"text","at":[-4.2,-3.2],"text":"粒線體"}]}
```
正三角形與高（正多邊形）：頂點不用自己算，用 regular 畫、names 替頂點命名再引用；高、輔助線用短虛線。
```json
{"view":{"xMin":-2.6,"xMax":2.6,"yMin":-1.7,"yMax":2.6},"elements":[{"type":"regular","sides":3,"center":[0,0],"radius":2,"names":["A","B","C"],"style":{"fill":"blue-1","color":"blue-6"}},{"type":"point","at":"A","label":"A","labelPos":"sw"},{"type":"point","at":"B","label":"B","labelPos":"se"},{"type":"point","at":"C","label":"C","labelPos":"n"},{"type":"point","at":[0,-1],"name":"H","label":"H","labelPos":"s"},{"type":"segment","from":"C","to":"H","style":{"dashed":true,"color":"gray-6"}},{"type":"angle","vertex":"H","from":"B","to":"C","right":true}]}
```
愛心（混合曲線的尖角）：曲線一定通過每個點，尖端與凹口用 corners。
```json
{"view":{"xMin":-3,"xMax":3,"yMin":-3,"yMax":3},"elements":[{"type":"polygon","points":[[0,-2.5],[2.2,0.4],[1.2,2],[0,1],[-1.2,2],[-2.2,0.4]],"curve":true,"corners":[0,3],"style":{"fill":"pink-3","color":"red-6"}}]}
```
溫度的漸層：rect 填線性漸層，由下到上變熱。
```json
{"view":{"xMin":0,"xMax":4,"yMin":0,"yMax":6},"elements":[{"type":"rect","from":[1,0.5],"to":[3,5.5],"style":{"fill":{"type":"linear","angle":90,"colors":["blue-3","yellow-3","red-5"]}}},{"type":"text","at":[2,5.8],"text":"熱"},{"type":"text","at":[2,0.2],"text":"冷"}]}
```
3D 曲面（馬鞍面）：
```json
{"axes3d":true,"view3d":{"azimuth":35,"elevation":25},"elements":[{"type":"surface","expr":"x^2-y^2","x":[-2,2],"y":[-2,2],"grid":20}]}
```

## 6. 注意
- 幾何圖用 `aspect:"equal"`（預設），資料圖兩軸尺度差很多時用 `"fit"`。
- 標籤重疊時用 labelPos 換方向；作圖用的點用 `hidden:true`，只留名稱。
- 虛線：高、輔助線、3D 被擋住的邊用短虛線（`dashed:true`）；對稱軸、中心線、光軸，以及要和輔助線分開的第二種線用長虛線（`dashed:"long"`）。
- 文字只放短的名稱或數值；長的說明寫在白板，不放在圖上。
- 畫完一定看回傳的圖，位置、標籤錯了就用 replace_path 重畫。
