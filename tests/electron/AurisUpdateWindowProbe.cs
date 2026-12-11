using System;
using System.Diagnostics;
using System.IO;
internal static class AurisWindowProbe {
  private static bool Matches(Process p, string path) { try {return String.Equals(Path.GetFullPath(p.MainModule.FileName), path, StringComparison.OrdinalIgnoreCase);} catch {return false;} }
  public static int Main(string[] a) {
    if(a.Length<2) return 2;
    var path=Path.GetFullPath(a[1]);
    if(!String.Equals(Path.GetFileName(path),"Auris.exe",StringComparison.OrdinalIgnoreCase)) return 3;
    if(a[0]=="close" && a.Length==3){using(var p=Process.GetProcessById(Int32.Parse(a[2]))){if(!Matches(p,path)||p.MainWindowHandle==IntPtr.Zero)return 4;Console.WriteLine(p.CloseMainWindow());return 0;}}
    if(a[0]!="visible" && a[0]!="state")return 5;
    foreach(var p in Process.GetProcessesByName("Auris")){using(p){try{if(!Matches(p,path))continue; if(a[0]=="visible"){if(p.MainWindowHandle!=IntPtr.Zero)Console.WriteLine(p.Id);}else Console.WriteLine(p.Id+" window="+(p.MainWindowHandle!=IntPtr.Zero));}catch(InvalidOperationException){}}}
    return 0;
  }
}
