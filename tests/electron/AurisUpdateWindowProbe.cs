using System;
using System.Diagnostics;
using System.IO;
using Microsoft.Win32;
using System.Collections.Generic;
using System.Windows.Automation;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
internal static class AurisWindowProbe {
  private static bool Matches(Process p, string path) { try {return String.Equals(Path.GetFullPath(p.MainModule.FileName), path, StringComparison.OrdinalIgnoreCase);} catch {return false;} }
  static void Report(string exe) {
    foreach(var v in new[]{RegistryView.Registry64,RegistryView.Registry32}) foreach(var hive in new[]{RegistryHive.CurrentUser,RegistryHive.LocalMachine}) {
      using(var rk=RegistryKey.OpenBaseKey(hive,v))using(var keys=rk.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall")){
        if(keys==null)continue;foreach(var key in keys.GetSubKeyNames())using(var a=keys.OpenSubKey(key)){if(a==null || !Convert.ToString(a.GetValue("DisplayName")).StartsWith("Auris",StringComparison.OrdinalIgnoreCase))continue;using(var loc=rk.OpenSubKey("Software\\"+key)){Console.WriteLine("REG "+v+" "+hive+" v="+a.GetValue("DisplayVersion")+" icon="+a.GetValue("DisplayIcon")+" install="+(loc==null?"":loc.GetValue("InstallLocation")));}}
      }
    }
    foreach(var p in Process.GetProcesses()) using(p) try {
      var n=p.ProcessName; if(!(n.StartsWith("Auris",StringComparison.OrdinalIgnoreCase)||n.StartsWith("Uninstall Auris",StringComparison.OrdinalIgnoreCase)||n=="old-uninstaller"||n=="7za"||n=="7z"||n=="powershell"))continue;
      var hwnd=p.MainWindowHandle;Console.WriteLine(n+" pid="+p.Id+" cpu="+p.TotalProcessorTime.TotalSeconds.ToString("F1")+" win="+(hwnd!=IntPtr.Zero)+" title="+p.MainWindowTitle);
      if(hwnd!=IntPtr.Zero && n!="Auris" && n!="powershell"){
        try{var win=AutomationElement.FromHandle(hwnd); var els=win.FindAll(TreeScope.Descendants,new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text)));
          var labels=new List<string>();for(int i=0;i<Math.Min(els.Count,12);i++){var val=els[i].Current.Name;if(!String.IsNullOrWhiteSpace(val))labels.Add(val.Substring(0,Math.Min(160,val.Length)));} Console.WriteLine("installer-dialog "+String.Join(" | ",labels));}catch{}
      }
    } catch{}
  }

  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc fn,IntPtr data);
  private delegate bool EnumWindowsProc(IntPtr hwnd,IntPtr data);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)] private struct Rect { public int L,T,R,B; }
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
  static List<IntPtr> Windows(int pid) {
    var list=new List<IntPtr>();EnumWindows(delegate(IntPtr h,IntPtr x){uint p;GetWindowThreadProcessId(h,out p);if(p==pid && IsWindowVisible(h)) list.Add(h);return true;},IntPtr.Zero);
    list.Sort(delegate(IntPtr a,IntPtr b){Rect aa,bb;GetWindowRect(a,out aa);GetWindowRect(b,out bb);return ((bb.R-bb.L)*(bb.B-bb.T)).CompareTo((aa.R-aa.L)*(aa.B-aa.T));});return list;}
  static AutomationElement Named(int pid,string name) {foreach(var h in Windows(pid))try{
      var root=AutomationElement.FromHandle(h);var nameCondition=new PropertyCondition(AutomationElement.NameProperty,name);
      var typeCondition=new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.MenuItem),new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button));
      var match=root.FindFirst(TreeScope.Descendants,new AndCondition(nameCondition,typeCondition));if(match!=null)return match;}catch{}return null;}
  static bool OwnedForeground(int pid){uint p;GetWindowThreadProcessId(GetForegroundWindow(),out p);return p==pid;}
  static void AsyncAction(AutomationElement el) {var t=new Thread(delegate(){try{
      object p;if(el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out p) && ((ExpandCollapsePattern)p).Current.ExpandCollapseState!=ExpandCollapseState.LeafNode){((ExpandCollapsePattern)p).Expand();return;}
      if(el.TryGetCurrentPattern(InvokePattern.Pattern,out p))((InvokePattern)p).Invoke();
    }catch{}});t.IsBackground=true;t.SetApartmentState(ApartmentState.STA);t.Start();}
  // A BrowserWindow close is not the same as File > Exit: Auris may keep a
  // companion window alive. Address only the genuine app at the isolated path.
  static int QuitMenu(string path,int pid){using(var p=Process.GetProcessById(pid)){if(!Matches(p,path))return 21;}
    var wins=Windows(pid);if(wins.Count==0)return 22;SetForegroundWindow(wins[0]);Thread.Sleep(160);
    var file=Named(pid,"File");if(file!=null)AsyncAction(file);else if(OwnedForeground(pid)){SendKeys.SendWait("{F10}");Thread.Sleep(100);SendKeys.SendWait("{DOWN}");}
    var deadline=DateTime.UtcNow.AddSeconds(5);while(DateTime.UtcNow<deadline){var exit=Named(pid,"Exit");if(exit!=null){AsyncAction(exit);Thread.Sleep(450);Console.WriteLine("File > Exit");return 0;}Thread.Sleep(100);}
    // There is no Windows Ctrl+Q accelerator. If accessibility is unavailable,
    // use the same production File menu, whose verified final item is Exit.
    if(!OwnedForeground(pid))return 23;
    SendKeys.SendWait("{ESC}");SendKeys.SendWait("{ESC}");SendKeys.SendWait("{F10}");Thread.Sleep(150);SendKeys.SendWait("{DOWN}");Thread.Sleep(150);SendKeys.SendWait("{END}");Thread.Sleep(100);SendKeys.SendWait("{ENTER}");
    Console.WriteLine("File > Exit via foreground menu keys");return 0;}


  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] private static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
  static int ResumeEdit(string path,int pid,string marker,string added) {
    using(var p=Process.GetProcessById(pid)){if(!Matches(p,path))return 31;}
    if(!marker.StartsWith("Windows migration marker 1.0.") || !added.StartsWith(" editable after restart 1.0."))return 32;
    var deadline=DateTime.UtcNow.AddSeconds(11);while(DateTime.UtcNow<deadline){foreach(var h in Windows(pid))try{
      var root=AutomationElement.FromHandle(h);var cond=new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text),new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit));
      var items=root.FindAll(TreeScope.Descendants,cond);
      for(var i=0;i<items.Count;i++){var item=items[i];if(item.Current.IsOffscreen || !item.Current.Name.Contains(marker)) continue;var rect=item.Current.BoundingRectangle;if(rect.Width<4||rect.Height<3)continue;
        SetForegroundWindow(h);Thread.Sleep(100);if(!OwnedForeground(pid))continue;
        int x=(int)(rect.X+Math.Min(rect.Width/2,60)),y=(int)(rect.Y+rect.Height/2);
        SetCursorPos(x,y);mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);
        SendKeys.SendWait("{END}");SendKeys.SendWait(added);SendKeys.SendWait("^s");Console.WriteLine("edited visible synthetic note in automatic relaunch");return 0;}
      }catch{}Thread.Sleep(180);}return 33;}

  [STAThread] public static int Main(string[] a) {
    if(a.Length<2) return 2;
    var path=Path.GetFullPath(a[1]);
    if(!String.Equals(Path.GetFileName(path),"Auris.exe",StringComparison.OrdinalIgnoreCase)) return 3;
    if(a[0]=="resumeedit" && a.Length==5)return ResumeEdit(path,Int32.Parse(a[2]),a[3],a[4]);
    if(a[0]=="quitmenu" && a.Length==3)return QuitMenu(path,Int32.Parse(a[2]));
    if(a[0]=="report"){Report(path);return 0;}
    if(a[0]=="close" && a.Length==3){using(var p=Process.GetProcessById(Int32.Parse(a[2]))){if(!Matches(p,path)||p.MainWindowHandle==IntPtr.Zero)return 4;Console.WriteLine(p.CloseMainWindow());return 0;}}
    if(a[0]!="visible" && a[0]!="state")return 5;
    foreach(var p in Process.GetProcessesByName("Auris")){using(p){try{if(!Matches(p,path))continue; if(a[0]=="visible"){if(p.MainWindowHandle!=IntPtr.Zero)Console.WriteLine(p.Id);}else Console.WriteLine(p.Id+" window="+(p.MainWindowHandle!=IntPtr.Zero));}catch(InvalidOperationException){}}}
    return 0;
  }
}
