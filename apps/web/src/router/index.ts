import { createRouter, createWebHashHistory } from "vue-router";
import { useHelloStore } from "@/stores/hello";
import { useWorkspaceStore } from "@/stores/workspace";
import { currentUser, publicWeb } from "@/stores/multiTenant";
import { adminRoute } from "@/pages/multiTenant/router";
import { ElMessage } from "element-plus";
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: "/",
      redirect: () => publicWeb.value ? "/home" : "/hello",
    },
    {
      path: "/hello",
      beforeEnter: async () => publicWeb.value || await useHelloStore().load() ? { path: "/home", replace: true } : true,
      component: () => import("@/pages/hello/index.vue"),
    },
    {
      path: "/home",
      component: () => import("@/pages/home/index.vue"),
      children: [
        // 这些栏目继续由首页控制挂载；充值使用独立的子路由视图。
        { path: ":section(assets|autoEpisode|videoRecreation)", name: "homeSection", components: {} },
        {
          path: "recharge",
          name: "recharge",
          beforeEnter: () => publicWeb.value && currentUser.value?.role === "user" ? true : { path: "/home", replace: true },
          component: () => import("@/pages/home/recharge.vue"),
        },
      ],
    },
    {
      path: "/canvas",
      redirect: "/workspace",
    },
    {
      path: "/workspace",
      beforeEnter: async () => {
        if (!publicWeb.value) return true;
        const workspace = useWorkspaceStore();
        if (!workspace.project) return { path: "/home", replace: true };
        try {
          const previousDirectory = workspace.project.directory;
          const directory = await workspace.resolveProjectDirectory(previousDirectory);
          if (directory !== previousDirectory) await workspace.openProject(directory, previousDirectory);
          return true;
        } catch (error) {
          ElMessage.error(error instanceof Error ? error.message : "无法打开项目，请重新选择项目文件夹");
          return { path: "/home", replace: true };
        }
      },
      component: () => import("@/pages/workspace/index.vue"),
    },
    adminRoute,
  ],
});
export default router;
