# YouTube Guard: what the child sees on the screen - countdown clock and messages
# (also read aloud). Started by watch.ps1 in the user's session when there is
# something to show; exits when there is nothing left.
param([int]$Port = 8099)
$ErrorActionPreference = 'Stop'
$api = "http://127.0.0.1:$Port/api"
$headers = @{ 'X-YTG' = '1' }

Add-Type -Namespace Ytg -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
'@
[void][Ytg.Native]::SetProcessDPIAware()
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

function New-Window([string]$body, [string]$attributes = '') {
  [Windows.Markup.XamlReader]::Parse(@"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
  WindowStyle="None" AllowsTransparency="True" Background="Transparent" Topmost="True" ShowInTaskbar="False"
  ShowActivated="False" ResizeMode="NoResize" SizeToContent="WidthAndHeight" FontFamily="Segoe UI" $attributes>
$body
</Window>
"@)
}

# ---------------- clock ----------------

function New-Clock {
  $w = New-Window @'
  <StackPanel Margin="12" HorizontalAlignment="Left">
    <Viewbox x:Name="Face" Width="150" Height="150" HorizontalAlignment="Left">
      <Grid Width="150" Height="150">
        <Ellipse Fill="White"><Ellipse.Effect><DropShadowEffect BlurRadius="10" ShadowDepth="2" Opacity="0.4"/></Ellipse.Effect></Ellipse>
        <Ellipse Margin="7" Fill="#ECEFF1"/>
        <Path x:Name="Pie"/>
        <Ellipse Width="84" Height="84" Fill="White"/>
        <StackPanel VerticalAlignment="Center">
          <TextBlock x:Name="Number" FontSize="38" FontWeight="Bold" HorizontalAlignment="Center" Foreground="#263238" Margin="0,-6,0,0"/>
          <TextBlock x:Name="Unit" FontSize="14" HorizontalAlignment="Center" Foreground="#546E7A" Margin="0,-6,0,0"/>
        </StackPanel>
      </Grid>
    </Viewbox>
    <Button x:Name="More" Margin="0,10,0,0" Cursor="Hand" Visibility="Collapsed" HorizontalAlignment="Left">
      <Button.Template><ControlTemplate TargetType="Button">
        <Border x:Name="B" Background="#1E88E5" CornerRadius="22" Padding="24,12">
          <ContentPresenter/>
        </Border>
        <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="B" Property="Background" Value="#1565C0"/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Button.Template>
      <TextBlock Text="עוד קצת זמן?" FontSize="28" FontWeight="Bold" Foreground="White" FlowDirection="RightToLeft"/>
    </Button>
    <Border x:Name="Note" Margin="0,10,0,0" Background="#FFF8E1" CornerRadius="22" Padding="20,10" Visibility="Collapsed" HorizontalAlignment="Left">
      <TextBlock x:Name="NoteText" FontSize="20" FontWeight="SemiBold" Foreground="#4E342E" FlowDirection="RightToLeft"/>
    </Border>
  </StackPanel>
'@
  $c = @{ Window = $w; Moved = $false }
  foreach ($n in 'Face', 'Pie', 'Number', 'Unit', 'More', 'Note', 'NoteText') { $c[$n] = $w.FindName($n) }
  $c
}

# Slice from 12 o'clock, clockwise, for the time that is left.
function Get-PieData([double]$fraction) {
  $f = [Math]::Max(0.0, [Math]::Min(0.9999, $fraction))
  $a = 2 * [Math]::PI * $f
  $x = 75 + 68 * [Math]::Sin($a); $y = 75 - 68 * [Math]::Cos($a)
  $large = if ($f -gt 0.5) { 1 } else { 0 }
  [string]::Format([Globalization.CultureInfo]::InvariantCulture, 'M 75,75 L 75,7 A 68,68 0 {0} 1 {1:0.###},{2:0.###} Z', $large, $x, $y)
}

function Update-Clock($c, $t) {
  $left = [double]$t.left
  $c.Pie.Data = [Windows.Media.Geometry]::Parse((Get-PieData ($left / [Math]::Max(1, [double]$t.total))))
  $color = if ($left -le 120) { '#E53935' } elseif ($left -le 300) { '#FB8C00' } else { '#43A047' }
  $c.Pie.Fill = [Windows.Media.BrushConverter]::new().ConvertFromString($color)
  if ($left -gt 60) { $c.Number.Text = [string][Math]::Ceiling($left / 60); $c.Unit.Text = 'דקות' }
  else { $c.Number.Text = [string][Math]::Max(0, [Math]::Floor($left)); $c.Unit.Text = 'שניות' }
  $size = if ($t.canAsk) { 210 } else { 150 }
  $c.Face.Width = $size; $c.Face.Height = $size
  $note = switch ($t.request) { 'pending' { 'שאלתי את אבא ואמא...' } 'denied' { 'אבא ואמא אמרו: לא הפעם' } default { '' } }
  $c.NoteText.Text = $note
  $c.Note.Visibility = if ($note) { 'Visible' } else { 'Collapsed' }
  $c.More.Visibility = if ($t.canAsk -and -not $note) { 'Visible' } else { 'Collapsed' }
}

# ---------------- messages ----------------

function New-Message([string]$text, [string]$kind) {
  $style = switch ($kind) {
    'bonus' { @{ Back = '#FFFDE7'; Edge = '#FDD835'; Title = 'כל הכבוד!'; Ink = '#E65100' } }
    'warning' { @{ Back = '#FFF3E0'; Edge = '#FB8C00'; Title = 'שימו לב'; Ink = '#E65100' } }
    default { @{ Back = '#E3F2FD'; Edge = '#1E88E5'; Title = 'הודעה מאבא ואמא'; Ink = '#0D47A1' } }
  }
  $w = New-Window @"
  <Grid Margin="16">
    <Border Background="$($style.Back)" BorderBrush="$($style.Edge)" BorderThickness="8" CornerRadius="36">
      <Border.Effect><DropShadowEffect BlurRadius="14" ShadowDepth="3" Opacity="0.4"/></Border.Effect>
      <Grid>
        <Canvas x:Name="Confetti" ClipToBounds="True"/>
        <StackPanel Margin="56,32" FlowDirection="RightToLeft">
          <TextBlock x:Name="Title" FontSize="40" FontWeight="Bold" Foreground="$($style.Ink)" HorizontalAlignment="Center" Margin="0,0,0,8"/>
          <TextBlock x:Name="Body" FontSize="52" FontWeight="SemiBold" Foreground="#263238" TextWrapping="Wrap" MaxWidth="1000" TextAlignment="Center"/>
        </StackPanel>
      </Grid>
    </Border>
  </Grid>
"@ 'WindowStartupLocation="CenterScreen"'
  $w.FindName('Title').Text = $style.Title
  $body = $w.FindName('Body')
  $body.Text = $text
  if ($text.Length -gt 80) { $body.FontSize = 36 }
  $w
}

function Add-Confetti($w) {
  $canvas = $w.FindName('Confetti'); $r = [Random]::new()
  $colors = '#E53935', '#FB8C00', '#FDD835', '#43A047', '#1E88E5', '#8E24AA'
  foreach ($i in 1..50) {
    $e = [Windows.Shapes.Ellipse]::new()
    $e.Width = $e.Height = $r.Next(10, 20)
    $e.Fill = [Windows.Media.BrushConverter]::new().ConvertFromString($colors[$r.Next($colors.Count)])
    [Windows.Controls.Canvas]::SetLeft($e, $r.NextDouble() * [Math]::Max(1, $canvas.ActualWidth))
    [Windows.Controls.Canvas]::SetTop($e, -20)
    $a = [Windows.Media.Animation.DoubleAnimation]::new(-20, $canvas.ActualHeight + 20, [Windows.Duration][TimeSpan]::FromSeconds(2 + 2 * $r.NextDouble()))
    $a.BeginTime = [TimeSpan]::FromSeconds(3 * $r.NextDouble())
    $a.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
    [void]$canvas.Children.Add($e)
    $e.BeginAnimation([Windows.Controls.Canvas]::TopProperty, $a)
  }
}

# Hebrew voice only; without one the message is just shown. Windows keeps its newer voices, the
# Hebrew one among them, in a separate list.
function New-Voice {
  foreach ($list in 'Speech_OneCore', 'Speech') {
    try {
      $category = New-Object -ComObject SAPI.SpObjectTokenCategory
      $category.SetId("HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\$list\Voices", $false)
      $found = $category.EnumerateTokens('Language=40D')
      if ($found.Count -eq 0) { continue }
      $v = New-Object -ComObject SAPI.SpVoice
      $v.Voice = $found.Item(0); $v.Rate = -1; $v.Volume = 100
      return $v
    } catch { }
  }
}

function Get-Speech([string]$text) { ($text -replace '[^\p{L}\p{M}\p{N}\p{P}\s]', ' ').Trim() }

# --- main ---

$mutex = [Threading.Mutex]::new($false, 'Local\YouTubeGuardDesktop')
try { if (-not $mutex.WaitOne(0)) { exit } } catch [Threading.AbandonedMutexException] { }

$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$version = (Get-Item $PSCommandPath).LastWriteTimeUtc
$voice = New-Voice
$app = @{ Clock = $null; Message = $null; CloseAt = [datetime]::MinValue; Failures = 0; Idle = 0; LastId = '' }

function Set-ClockPosition {
  $c = $app.Clock
  if ($c.Moved) { return }
  $area = [Windows.SystemParameters]::WorkArea
  $c.Window.Left = $area.Left + 8
  $c.Window.Top = $area.Bottom - $c.Window.ActualHeight - 8
}

function Show-Clock($t) {
  if (-not $t) {
    if ($app.Clock) { $app.Clock.Window.Close(); $app.Clock = $null }
    return
  }
  if (-not $app.Clock) {
    $app.Clock = New-Clock
    $app.Clock.Face.Add_MouseLeftButtonDown({ $app.Clock.Moved = $true; $app.Clock.Window.DragMove() })
    $app.Clock.Window.Add_SizeChanged({ if ($app.Clock) { Set-ClockPosition } })
    $app.Clock.More.Add_Click({
      try { Update-Clock $app.Clock (Invoke-RestMethod "$api/more" -Method Post -Headers $headers -TimeoutSec 3).timer } catch { }
    })
    Update-Clock $app.Clock $t
    $app.Clock.Window.Show()
    Set-ClockPosition
  } else { Update-Clock $app.Clock $t }
}

function Show-Message([string]$text, [string]$kind, [int]$seconds) {
  if ($app.Message) { $app.Message.Close() }
  $w = New-Message $text $kind
  $app.Message = $w
  $app.CloseAt = (Get-Date).AddSeconds($seconds)
  $w.Add_MouseLeftButtonDown({ $app.CloseAt = [datetime]::MinValue })
  $w.Show()
  if ($kind -eq 'bonus') { Add-Confetti $w }
}

function Step {
  # Another user is on the screen, it was locked by the bot, or a new version was installed.
  if ([Ytg.Native]::WTSGetActiveConsoleSessionId() -ne $session -or (Get-Item $PSCommandPath).LastWriteTimeUtc -ne $version) {
    [Windows.Threading.Dispatcher]::ExitAllFrames(); return
  }
  try { $s = Invoke-RestMethod "$api/desktop" -TimeoutSec 3; $app.Failures = 0 }
  catch { $s = $null; $app.Failures++; if ($app.Failures -gt 10) { [Windows.Threading.Dispatcher]::ExitAllFrames() }; return }

  Show-Clock $s.timer
  if ($s.message -and $s.message.id -ne $app.LastId) {
    $app.LastId = $s.message.id
    Show-Message $s.message.text $s.message.kind 15
    if ($voice) {
      $say = Get-Speech $s.message.text
      if ($s.message.kind -eq 'bonus') { $say = "כל הכבוד! $say" }
      if ($say) { [void]$voice.Speak($say, 1) }
    }
    $null = Invoke-RestMethod "$api/shown?id=$($s.message.id)" -Method Post -Headers $headers -TimeoutSec 3
  }
  if ($app.Message -and (Get-Date) -gt $app.CloseAt) { $app.Message.Close(); $app.Message = $null }

  $speaking = $voice -and $voice.Status.RunningState -eq 2
  if ($s.active -or $app.Message -or $speaking) { $app.Idle = 0 } else { $app.Idle++ }
  if ($app.Idle -gt 5) { [Windows.Threading.Dispatcher]::ExitAllFrames() }
}

$ticker = [Windows.Threading.DispatcherTimer]::new()
$ticker.Interval = [TimeSpan]::FromSeconds(1)
$ticker.Add_Tick({ try { Step } catch { } })
$ticker.Start()
[Windows.Threading.Dispatcher]::Run()
