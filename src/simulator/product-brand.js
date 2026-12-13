// 与官网共用同一个透明底公司标志；青色版本只改变颜色，不重绘轮廓。
// center / size 使用胸甲网格的真实局部坐标，着色器直接把纹理混入胸甲 diffuse，
// 不创建独立平面，因此图案会自然贴合曲面并继承胸甲的光照与阴影。
export const PRODUCT_BRAND_DECALS = {
  m1Edu: {
    link: "base_link",
    axis: "x",
    center: [0, .077],
    size: [.018, .018],
    src: "/brand/zeroth-mark-cyan.png",
  },
  bridge: {
    link: "waist_yaw_link",
    axis: "x",
    center: [0, .183],
    size: [.02, .02],
    src: "/brand/zeroth-mark-cyan.png",
  },
};
