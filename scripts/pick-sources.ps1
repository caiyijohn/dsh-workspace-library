param(
  [ValidateSet('Files', 'Folder')]
  [string]$Mode = 'Files',
  [Parameter(Mandatory = $true)]
  [string]$OutputFile,
  [string]$InitialPath = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$paths = @()
if ($Mode -eq 'Folder') {
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = '选择要加入知识库的文献文件夹（会递归读取其中支持的文档）'
  $dialog.ShowNewFolderButton = $false
  if ($InitialPath -and (Test-Path -LiteralPath $InitialPath -PathType Container)) {
    $dialog.SelectedPath = $InitialPath
  }
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    $paths = @($dialog.SelectedPath)
  }
  $dialog.Dispose()
} else {
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = '选择要加入知识库的文献（可多选）'
  $dialog.Multiselect = $true
  $dialog.CheckFileExists = $true
  $dialog.CheckPathExists = $true
  $dialog.Filter = '支持的文献|*.pdf;*.docx;*.pptx;*.xlsx;*.xlsm;*.html;*.htm;*.csv;*.tsv;*.txt;*.md|所有文件|*.*'
  if ($InitialPath -and (Test-Path -LiteralPath $InitialPath -PathType Container)) {
    $dialog.InitialDirectory = $InitialPath
  }
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    $paths = @($dialog.FileNames)
  }
  $dialog.Dispose()
}

$json = @{ paths = @($paths) } | ConvertTo-Json -Compress -Depth 3
[System.IO.File]::WriteAllText($OutputFile, $json, (New-Object System.Text.UTF8Encoding($false)))
