# IR Spectral Peak Fitting Software (IRFit 2.1)

用于 Windows 的本机红外光谱峰拟合程序。粘贴或拖入光谱数据，即可自动找峰、手动调整并批量拟合。所有计算、图形和文件转换都在本机完成，数据不会上传。

*Offline peak fitting for infrared spectra on Windows. Gaussian, Lorentzian and pseudo-Voigt peaks, polynomial baselines, batch and global fitting. The interface is in Chinese.*

## 下载使用

1. 在 [Releases](../../releases/latest) 下载 IRFit-2.1-windows.zip。
2. 解压后双击 IRFit.exe。需要 64 位 Windows 10 或 11，不需要安装 Python 或 Excel。
3. 程序没有数字签名，首次打开时 Windows 可能提示“Windows 已保护你的电脑”。确认文件来自本仓库后，点“更多信息”，再点“仍要运行”。

操作方法见 [使用指南](docs/IRFit%20使用指南.md)。附有 [六条双峰模拟光谱](docs/IRFit-demo.csv)，用于练习导入和拟合。模拟数据不代表实际测量。

## 主要功能

- 导入 CSV、TXT、TSV、DAT、XLSX，或直接粘贴，一次可导入多条光谱。
- 高斯、洛伦兹和伪 Voigt 峰，各峰可独立选择，最多 16 个。
- 自动找峰，或手动设置峰数、峰位、半高全宽、上下限和锁定项。
- 单谱、逐条和全局共享参数拟合，常数至三次多项式基线。
- 多谱叠加比对，导出 Excel、CSV、PNG 和 SVG。

## 从源码运行

在 Windows PowerShell 中使用 64 位 Python 3.13。建立虚拟环境并安装依赖需要访问包源，之后程序可离线运行。

~~~powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
~~~

可使用 --library 指定历史工作簿所在的只读目录，也可在 app.py 旁新建 library.txt，写入一行目录路径。未设置时历史工作簿列表为空，不影响导入和拟合。程序只监听 127.0.0.1 的动态端口，由 Edge 打开独立窗口。找不到 Edge 时使用系统浏览器。开发模式使用 --no-browser 会输出本机临时地址，并保持运行直到进程结束。

~~~powershell
.\.venv\Scripts\python.exe app.py --library 'D:\IR\Data' --no-browser
~~~

## 结构

- app.py 提供本地 HTTP 接口，网页位于 web 文件夹中。会话使用随机路径。图标取自 Lucide，许可见 web/icons-LICENSE.txt。
- dataio.py 负责项目读写及模板分派。rawio.py 负责分隔符识别、数据方向、波数列及信号映射。co.py、hod.py 和 globalfits.py 识别几种特定布局的历史工作簿，读取公式与计算缓存，不执行宏、外部链接或 Excel Solver。
- engine.py 计算高斯、洛伦兹和伪 Voigt 峰、基线、半高全宽、残差、积分和参数的解析导数，使用 SciPy 最小二乘求解。自动模式通过区间两端估算初始基线，在轻度平滑的信号上检测正负峰，使用原始测量值求解。全局模型对共用参数只创建一个优化变量。
- web/raw.js 与 web/mapping.js 管理多文件和粘贴预览。web/parameters.js 管理峰形、峰宽换算和区间设置。web/compare.js 负责跨采样网格的曲线和参数比对。
- reports.py 为终端用户生成静态 XLSX 结果、逐点明细及原生 Excel 散点图。
- tests 使用合成光谱检查拟合、导入、导出和项目读写，不需要任何实验数据。

## 回归测试和重新打包

~~~powershell
$env:OPENBLAS_NUM_THREADS = '1'
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
.\build.ps1
~~~

若有 library.txt，其中的路径会写入 exe。要分享给他人时使用 .\build.ps1 -Share，生成不含该路径的 build/share/IRFit.exe。

构建脚本将运行依赖、界面、图标和许可打入 dist/IRFit-2.1/IRFit.exe。应用不需要 Node、Excel 和外部网页资源。打包时若 PyInstaller 提示缺少 scipy.special._cdflib，本程序使用的最小二乘和拟合功能已在 Windows 单文件版中单独测试。

## 许可

IRFit 采用双许可，可任选其一：

- [MIT](LICENSE-MIT)
- [GNU GPL 第 3 版](LICENSE-GPL)

SPDX-License-Identifier: MIT OR GPL-3.0-only

除非另行说明，提交到本仓库的贡献同样按以上双许可授权。第三方组件保留各自的许可，图标许可见 [web/icons-LICENSE.txt](web/icons-LICENSE.txt)，打包程序内附完整清单。
