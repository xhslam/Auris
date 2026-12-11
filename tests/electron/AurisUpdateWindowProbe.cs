using System;
using System.Diagnostics;
using System.IO;
using Microsoft.Win32;
using System.Collections.Generic;
using System.Windows.Automation;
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
  public static int Main(string[] a) {
    if(a.Length<2) return 2;
    var path=Path.GetFullPath(a[1]);
    if(!String.Equals(Path.GetFileName(path),"Auris.exe",StringComparison.OrdinalIgnoreCase)) return 3;
    if(a[0]=="report"){Report(path);return 0;}
    if(a[0]=="close" && a.Length==3){using(var p=Process.GetProcessById(Int32.Parse(a[2]))){if(!Matches(p,path)||p.MainWindowHandle==IntPtr.Zero)return 4;Console.WriteLine(p.CloseMainWindow());return 0;}}
    if(a[0]!="visible" && a[0]!="state")return 5;
    foreach(var p in Process.GetProcessesByName("Auris")){using(p){try{if(!Matches(p,path))continue; if(a[0]=="visible"){if(p.MainWindowHandle!=IntPtr.Zero)Console.WriteLine(p.Id);}else Console.WriteLine(p.Id+" window="+(p.MainWindowHandle!=IntPtr.Zero));}catch(InvalidOperationException){}}}
    return 0;
  }
}
