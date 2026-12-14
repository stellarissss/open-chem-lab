import BenchScene from "./BenchScene";
import "./style.css";

/**
 * 应用外壳：全屏正立面实验台（Three.js 2.5D）+ HUD 浮层。
 * 主界面不显示服务版本/运行时长/WS 原始状态等开发信息（04 §八）。
 */
export default function App() {
  return (
    <div className="app">
      <BenchScene />
    </div>
  );
}
